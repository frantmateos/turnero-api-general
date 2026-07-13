import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../../config/index.js';
import { invalidateTenantCache } from '../../lib/tenant.js';
import { moduleLogger } from '../../lib/logger.js';
import { getSubscription } from './mp.client.js';
import * as repo from './repository.js';

const log = moduleLogger('billing.webhook');

interface WebhookBody {
  type?: string;
  topic?: string;
  action?: string;
  data?: { id?: string };
}

// Valida el header x-signature de MercadoPago (HMAC-SHA256).
// Manifest: `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` — data.id en
// minúsculas si es alfanumérico; se omite el segmento cuyo valor falte.
function isValidSignature(req: FastifyRequest, dataId: string | undefined): boolean {
  const secret = config.mpWebhookSecret;
  // En dev/test sin secreto configurado no validamos (MP no firma en el simulador
  // local). En producción `mpWebhookSecret` es obligatorio (config lo exige).
  if (!secret) {
    log.warn('MP_WEBHOOK_SECRET ausente: se omite la validación de firma (solo dev)');
    return true;
  }

  const signatureHeader = req.headers['x-signature'];
  const requestId = req.headers['x-request-id'];
  if (typeof signatureHeader !== 'string') return false;

  const parts = Object.fromEntries(
    signatureHeader.split(',').map((kv) => {
      const [k, v] = kv.split('=');
      return [k?.trim(), v?.trim()];
    }),
  );
  const ts = parts.ts;
  const v1 = parts.v1;
  if (!ts || !v1) return false;

  const normalizedId = dataId && /[A-Z]/.test(dataId) ? dataId.toLowerCase() : dataId;
  const segments: string[] = [];
  if (normalizedId) segments.push(`id:${normalizedId};`);
  if (typeof requestId === 'string' && requestId) segments.push(`request-id:${requestId};`);
  segments.push(`ts:${ts};`);
  const manifest = segments.join('');

  const computed = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(v1));
  } catch {
    return false;
  }
}

// Sincroniza el estado del tenant a partir de un evento de preapproval.
async function syncPreapproval(preapprovalId: string): Promise<void> {
  const preapproval = await getSubscription(preapprovalId);
  // Resolvemos por el id guardado o, si se perdió, por external_reference (=tenantId).
  const tenant =
    (await repo.findTenantBySubscriptionId(preapprovalId)) ??
    (preapproval.externalReference
      ? await repo.findTenantById(preapproval.externalReference)
      : null);

  if (!tenant) {
    log.warn({ preapprovalId }, 'Webhook: no se encontró tenant para el preapproval');
    return;
  }

  // Si el tenant aún no tenía el id (alta por checkout hosteado), lo persistimos.
  if (tenant.mpSubscriptionId !== preapprovalId) {
    await repo.setSubscription(tenant.id, preapprovalId, preapproval.status);
  } else {
    await repo.setSubscriptionStatus(tenant.id, preapproval.status);
  }
  invalidateTenantCache(tenant.id);
  log.info({ tenantId: tenant.id, status: preapproval.status }, 'Suscripción sincronizada por webhook');
}

async function handleWebhook(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const query = req.query as Record<string, string | undefined>;
  const body = (req.body ?? {}) as WebhookBody;
  const topic = body.type ?? body.topic ?? query['type'] ?? query['topic'];
  const dataId = body.data?.id ?? query['data.id'] ?? query['id'];

  if (!isValidSignature(req, dataId)) {
    log.warn({ topic }, 'Webhook con firma inválida: rechazado');
    // 401 evita que MP marque el endpoint como saludable si el secreto no coincide.
    return reply.code(401).send({ error: 'invalid signature' });
  }

  // Respondemos 200 SIEMPRE que la firma sea válida (ACK dentro de 22s). El
  // procesamiento es best-effort; si falla, MP reintenta y la idempotencia por
  // estado absoluto (patch al status actual) lo vuelve seguro.
  reply.code(200).send({ received: true });

  if (!dataId) return;
  if (topic === 'subscription_preapproval') {
    syncPreapproval(dataId).catch((err) =>
      log.error({ err, dataId }, 'Fallo procesando webhook subscription_preapproval'),
    );
  }
}

export async function mercadopagoWebhookRoutes(app: FastifyInstance): Promise<void> {
  // Público: sin auth ni resolveTenant, fuera de /api/v1.
  app.post('/webhooks/mercadopago', handleWebhook);
}
