import * as nodeCrypto from 'node:crypto';
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from 'fastify';
import { config, isProd } from '../../config/index.js';
import { invalidateTenantCache } from '../../lib/tenant.js';
import { db } from '../../db/index.js';
import { tenants } from '../../db/global/schema.js';
import { eq } from 'drizzle-orm';
import {
  getSubscription,
  getAuthorizedPayment,
  getPayment,
  type MpAuthorizedPayment,
  type MpPreapprovalStatus,
} from './mp.client.js';
import { findTenantByMpSubscriptionId, upsertPaymentMethod } from './repository.js';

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
      // Una suscripción autorizada ya no está en mora: limpiamos pastDueAt para
      // que no quede un período de gracia fantasma tras una reactivación.
      return { plan: 'active', subscriptionStatus: 'active', active: true, pastDueAt: null };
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

// Ventana de frescura del ts firmado. MP re-firma cada reintento con un ts
// nuevo, así que rechazar eventos viejos no rompe reintentos legítimos; sí
// impide reproducir una notificación capturada para retroceder estado.
const SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;

// El ts de x-signature puede venir en segundos o milisegundos según el emisor;
// normalizamos a ms (>1e12 ⇒ ya está en ms).
function isFreshTimestamp(ts: string): boolean {
  const num = Number(ts);
  if (!Number.isFinite(num)) return false;
  const tsMs = num > 1e12 ? num : num * 1000;
  return Math.abs(Date.now() - tsMs) <= SIGNATURE_MAX_AGE_MS;
}

// Verifica la firma del webhook según el esquema de MercadoPago:
// manifest = `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`
// HMAC-SHA256(manifest, secret) === v1, y ts dentro de la ventana de frescura.
// Devuelve true si la firma es válida o si en dev no hay secret configurado.
function isValidSignature(
  req: FastifyRequest,
  dataId: string | undefined,
  log: FastifyBaseLogger,
): boolean {
  const secret = config.mpWebhookSecret;
  if (!secret) {
    if (isProd) {
      log.error('MP_WEBHOOK_SECRET ausente en producción: evento rechazado');
      return false;
    }
    log.warn('MP_WEBHOOK_SECRET ausente (dev): verificación de firma omitida');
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
  if (!nodeCrypto.timingSafeEqual(expectedBuf, receivedBuf)) return false;

  if (!isFreshTimestamp(sig.ts)) {
    log.warn({ ts: sig.ts }, 'Firma válida pero ts fuera de ventana: posible replay');
    return false;
  }
  return true;
}

async function applyTenantPatch(
  tenantId: string,
  patch: TenantPatch,
  log: FastifyBaseLogger,
): Promise<void> {
  await db.update(tenants).set(patch).where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
  log.info(
    {
      tenantId,
      plan: patch.plan,
      subscriptionStatus: patch.subscriptionStatus,
      active: patch.active,
    },
    'Estado de tenant actualizado por webhook',
  );
}

// Resuelve el cambio para un evento de suscripción (preapproval): consulta el
// estado real en MP y lo mapea. No confía en el payload del webhook.
async function resolvePreapprovalPatch(
  dataId: string,
  log: FastifyBaseLogger,
): Promise<{ tenantId: string; patch: TenantPatch } | null> {
  const sub = await getSubscription(dataId);
  const tenant = await findTenantByMpSubscriptionId(sub.id);
  if (!tenant) {
    log.warn({ subscriptionId: sub.id }, 'Sin tenant para la suscripción');
    return null;
  }
  const patch = patchForStatus(sub.status);
  if (!patch) {
    log.warn({ status: sub.status, tenantId: tenant.id }, 'Estado de MP no manejado');
    return null;
  }
  return { tenantId: tenant.id, patch };
}

// Resuelve el cambio para un cobro recurrente (authorized_payment): consulta el
// pago real en MP, ubica el tenant por su preapproval_id y mapea el resultado.
async function resolveRecurringPaymentPatch(
  dataId: string,
  log: FastifyBaseLogger,
): Promise<{ tenantId: string; patch: TenantPatch } | null> {
  const ap = await getAuthorizedPayment(dataId);
  if (!ap.preapproval_id) {
    log.error({ authorizedPaymentId: ap.id }, 'authorized_payment sin preapproval_id');
    return null;
  }
  const tenant = await findTenantByMpSubscriptionId(ap.preapproval_id);
  if (!tenant) {
    log.warn({ subscriptionId: ap.preapproval_id }, 'Sin tenant para la suscripción');
    return null;
  }
  const patch = patchForRecurringPayment(ap, tenant);
  if (!patch) return null; // estado de pago no terminal: sin cambios

  // En el flujo redirect nunca vemos la tarjeta: la recuperamos del pago
  // confirmado para mostrarle al cliente con qué tarjeta se cobra. Fire-and-
  // forget: implica otra llamada a MP y no debe demorar el patch de estado.
  if (ap.payment?.status === 'approved' && ap.payment.id != null) {
    void persistCardFromPayment(tenant.id, ap.payment.id, log);
  }

  return { tenantId: tenant.id, patch };
}

// Persiste los datos no sensibles de la tarjeta (marca, últimos 4, vencimiento)
// a partir de un pago aprobado. Best-effort: cualquier error se loguea y se
// ignora para no afectar el patch de estado del tenant.
async function persistCardFromPayment(
  tenantId: string,
  paymentId: number,
  log: FastifyBaseLogger,
): Promise<void> {
  try {
    const payment = await getPayment(paymentId);
    await upsertPaymentMethod(tenantId, {
      brand: payment.payment_method_id ?? null,
      lastFour: payment.card?.last_four_digits ?? null,
      expMonth: payment.card?.expiration_month ?? null,
      expYear: payment.card?.expiration_year ?? null,
    });
  } catch (err) {
    log.warn({ err, tenantId }, 'No se pudo guardar la tarjeta del pago');
  }
}

async function handleWebhook(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const log = req.log.child({ module: 'mp-webhook' });
  try {
    const query = req.query as Record<string, string | undefined>;
    const body = (req.body ?? {}) as WebhookBody;
    // data.id puede venir por query (?data.id=) o en el body.
    const dataId = query['data.id'] ?? body.data?.id;

    if (!isValidSignature(req, dataId, log)) {
      log.warn('Firma inválida, ausente o vencida: evento rechazado');
      return reply.status(401).send({ received: false });
    }

    if (!dataId) {
      log.warn('Evento sin data.id: ignorado');
      return reply.status(200).send({ received: true });
    }

    // No confiamos en el payload: consultamos el recurso real en MP según el tipo.
    let resolved: { tenantId: string; patch: TenantPatch } | null;
    switch (body.type) {
      case 'subscription_preapproval':
        resolved = await resolvePreapprovalPatch(dataId, log);
        break;
      case 'subscription_authorized_payment':
        resolved = await resolveRecurringPaymentPatch(dataId, log);
        break;
      default:
        return reply.status(200).send({ received: true });
    }

    if (resolved) {
      // Idempotente: el patch fija valores absolutos derivados del estado actual.
      await applyTenantPatch(resolved.tenantId, resolved.patch, log);
    }
    return reply.status(200).send({ received: true });
  } catch (err) {
    // 500 para que MP reintente: un fallo transitorio (API de MP caída, DB)
    // no debe perder el evento — un `cancelled` perdido dejaría al tenant
    // activo para siempre. Los patches son idempotentes, reintentar es seguro.
    const body = (req.body ?? {}) as WebhookBody;
    log.error({ err, type: body.type }, 'Error procesando webhook: MP reintentará');
    return reply.status(500).send({ received: false });
  }
}

// Endpoint público (sin auth ni resolveTenant). Registrar fuera del grupo /api/v1.
export async function mercadopagoWebhookRoutes(app: FastifyInstance): Promise<void> {
  app.post('/webhooks/mercadopago', handleWebhook);
}
