import * as nodeCrypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config, isProd } from '../../config/index.js';
import { invalidateTenantCache } from '../../lib/tenant.js';
import { db } from '../../db/index.js';
import { tenants } from '../../db/global/schema.js';
import { eq } from 'drizzle-orm';
import { getSubscription, type MpPreapprovalStatus } from './mp.client.js';
import { findTenantByMpSubscriptionId } from './repository.js';

interface WebhookBody {
  type?: string;
  action?: string;
  data?: { id?: string };
}

// Cambios a aplicar al tenant según el estado de MP. `undefined` = sin cambio.
type TenantPatch = { plan?: string; subscriptionStatus: string; active?: boolean };

function patchForStatus(status: MpPreapprovalStatus): TenantPatch | null {
  switch (status) {
    case 'authorized':
      return { plan: 'active', subscriptionStatus: 'active', active: true };
    case 'pending':
      return { subscriptionStatus: 'pending' }; // plan y active sin cambio
    case 'paused':
      return { plan: 'paused', subscriptionStatus: 'paused', active: false };
    case 'cancelled':
      return { plan: 'canceled', subscriptionStatus: 'canceled', active: false };
    default:
      return null;
  }
}

// Parsea el header x-signature de MP: "ts=1700000000,v1=abcdef...".
function parseSignature(header: string | undefined): { ts: string; v1: string } | null {
  if (!header) return null;
  const parts = header.split(',').reduce<Record<string, string>>((acc, kv) => {
    const [k, v] = kv.split('=');
    if (k && v) acc[k.trim()] = v.trim();
    return acc;
  }, {});
  if (!parts.ts || !parts.v1) return null;
  return { ts: parts.ts, v1: parts.v1 };
}

// Verifica la firma del webhook según el esquema de MercadoPago:
// manifest = `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`
// HMAC-SHA256(manifest, secret) === v1.
// Devuelve true si la firma es válida o si en dev no hay secret configurado.
function isValidSignature(req: FastifyRequest, dataId: string | undefined): boolean {
  const secret = config.mpWebhookSecret;
  if (!secret) {
    if (isProd) {
      console.error('[mp-webhook] MP_WEBHOOK_SECRET no configurado en producción: se rechaza');
      return false;
    }
    console.warn('[mp-webhook] MP_WEBHOOK_SECRET no configurado (dev): se omite verificación');
    return true;
  }

  const sig = parseSignature(req.headers['x-signature'] as string | undefined);
  if (!sig) return false;
  const requestId = (req.headers['x-request-id'] as string | undefined) ?? '';

  const manifest = `id:${dataId ?? ''};request-id:${requestId};ts:${sig.ts};`;
  const expected = nodeCrypto.createHmac('sha256', secret).update(manifest).digest('hex');

  const expectedBuf = Buffer.from(expected);
  const receivedBuf = Buffer.from(sig.v1);
  if (expectedBuf.length !== receivedBuf.length) return false;
  return nodeCrypto.timingSafeEqual(expectedBuf, receivedBuf);
}

async function applyTenantPatch(tenantId: string, patch: TenantPatch): Promise<void> {
  await db.update(tenants).set(patch).where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

async function handleWebhook(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  try {
    const query = req.query as Record<string, string | undefined>;
    const body = (req.body ?? {}) as WebhookBody;
    // data.id puede venir por query (?data.id=) o en el body.
    const dataId = query['data.id'] ?? body.data?.id;

    if (!isValidSignature(req, dataId)) {
      console.error('[mp-webhook] Firma inválida o ausente, se ignora el evento');
      return reply.status(200).send({ received: true });
    }

    // Solo nos interesan eventos de suscripción.
    if (body.type !== 'subscription_preapproval') {
      return reply.status(200).send({ received: true });
    }

    if (!dataId) {
      console.error('[mp-webhook] Evento de suscripción sin data.id');
      return reply.status(200).send({ received: true });
    }

    // No confiamos en el payload: consultamos el estado real en MP.
    const sub = await getSubscription(dataId);
    const tenant = await findTenantByMpSubscriptionId(sub.id);
    if (!tenant) {
      console.error(`[mp-webhook] No hay tenant para la suscripción ${sub.id}`);
      return reply.status(200).send({ received: true });
    }

    const patch = patchForStatus(sub.status);
    if (!patch) {
      console.warn(`[mp-webhook] Estado de MP no manejado: ${sub.status}`);
      return reply.status(200).send({ received: true });
    }

    // Idempotente: el patch fija valores absolutos derivados del estado actual.
    await applyTenantPatch(tenant.id, patch);
    return reply.status(200).send({ received: true });
  } catch (err) {
    // Siempre 200 para que MP no reintente indefinidamente; logueamos el error.
    console.error('[mp-webhook] Error procesando webhook:', err);
    return reply.status(200).send({ received: true });
  }
}

// Endpoint público (sin auth ni resolveTenant). Registrar fuera del grupo /api/v1.
export async function mercadopagoWebhookRoutes(app: FastifyInstance): Promise<void> {
  app.post('/webhooks/mercadopago', handleWebhook);
}
