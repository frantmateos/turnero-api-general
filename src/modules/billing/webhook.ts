import * as nodeCrypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config, isProd } from '../../config/index.js';
import { invalidateTenantCache } from '../../lib/tenant.js';
import { db } from '../../db/index.js';
import { tenants } from '../../db/global/schema.js';
import { eq } from 'drizzle-orm';
import {
  getSubscription,
  getAuthorizedPayment,
  type MpAuthorizedPayment,
  type MpPreapprovalStatus,
} from './mp.client.js';
import { findTenantByMpSubscriptionId } from './repository.js';

interface WebhookBody {
  type?: string;
  action?: string;
  data?: { id?: string };
}

// Cambios a aplicar al tenant según el estado de MP. `undefined` = sin cambio.
type TenantPatch = { plan?: string; subscriptionStatus: string; active?: boolean; pastDueAt?: Date | null };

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

// Cambios a aplicar según el resultado de un cobro recurrente. Solo actuamos
// ante estados terminales del pago: un cobro aprobado (re)activa el tenant
// —recuperándolo de past_due—, y uno rechazado inicia el período de gracia
// (7 días) sin bloquear el acceso todavía. El job diario corta el acceso si
// el tenant no resuelve el pago dentro de ese plazo.
// Se recibe el tenant para no sobreescribir pastDueAt en reintentos fallidos
// (el timer de gracia corre desde el primer fallo, no desde el último).
function patchForRecurringPayment(
  ap: MpAuthorizedPayment,
  tenant: { pastDueAt: Date | null },
): TenantPatch | null {
  switch (ap.payment?.status) {
    case 'approved':
      return { plan: 'active', subscriptionStatus: 'active', active: true, pastDueAt: null };
    case 'rejected':
    case 'cancelled':
      return {
        plan: 'past_due',
        subscriptionStatus: 'past_due',
        active: true,
        pastDueAt: tenant.pastDueAt ?? new Date(),
      };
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

// Resuelve el cambio para un evento de suscripción (preapproval): consulta el
// estado real en MP y lo mapea. No confía en el payload del webhook.
async function resolvePreapprovalPatch(
  dataId: string,
): Promise<{ tenantId: string; patch: TenantPatch } | null> {
  const sub = await getSubscription(dataId);
  const tenant = await findTenantByMpSubscriptionId(sub.id);
  if (!tenant) {
    console.error(`[mp-webhook] No hay tenant para la suscripción ${sub.id}`);
    return null;
  }
  const patch = patchForStatus(sub.status);
  if (!patch) {
    console.warn(`[mp-webhook] Estado de MP no manejado: ${sub.status}`);
    return null;
  }
  return { tenantId: tenant.id, patch };
}

// Resuelve el cambio para un cobro recurrente (authorized_payment): consulta el
// pago real en MP, ubica el tenant por su preapproval_id y mapea el resultado.
async function resolveRecurringPaymentPatch(
  dataId: string,
): Promise<{ tenantId: string; patch: TenantPatch } | null> {
  const ap = await getAuthorizedPayment(dataId);
  if (!ap.preapproval_id) {
    console.error(`[mp-webhook] authorized_payment ${ap.id} sin preapproval_id`);
    return null;
  }
  const tenant = await findTenantByMpSubscriptionId(ap.preapproval_id);
  if (!tenant) {
    console.error(`[mp-webhook] No hay tenant para la suscripción ${ap.preapproval_id}`);
    return null;
  }
  const patch = patchForRecurringPayment(ap, tenant);
  if (!patch) return null; // estado de pago no terminal: sin cambios
  return { tenantId: tenant.id, patch };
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

    if (!dataId) {
      console.error('[mp-webhook] Evento sin data.id, se ignora');
      return reply.status(200).send({ received: true });
    }

    // No confiamos en el payload: consultamos el recurso real en MP según el tipo.
    let resolved: { tenantId: string; patch: TenantPatch } | null;
    switch (body.type) {
      case 'subscription_preapproval':
        resolved = await resolvePreapprovalPatch(dataId);
        break;
      case 'subscription_authorized_payment':
        resolved = await resolveRecurringPaymentPatch(dataId);
        break;
      default:
        return reply.status(200).send({ received: true });
    }

    if (resolved) {
      // Idempotente: el patch fija valores absolutos derivados del estado actual.
      await applyTenantPatch(resolved.tenantId, resolved.patch);
    }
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
