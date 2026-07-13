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
import { tenants, mpWebhookEvents, type Tenant } from '../../db/global/schema.js';
import { eq } from 'drizzle-orm';
import {
  getSubscription,
  getAuthorizedPayment,
  getPayment,
  cancelSubscription,
  type MpAuthorizedPayment,
  type MpPreapprovalStatus,
} from './mp.client.js';
import {
  findTenantByMpSubscriptionId,
  findTenantById,
  attachSubscriptionId,
  setSubscriptionActive,
  clearPendingReplacement,
  findTenantOwnerContact,
  findPaymentMethod,
  claimPastDueReminder,
  unclaimPastDueReminder,
  upsertPaymentMethod,
} from './repository.js';
import { sendPaymentFailedEmail } from '../../lib/email.js';
import { GRACE_DAYS } from './constants.js';

interface WebhookBody {
  id?: string | number; // id de la notificación (para dedupe)
  type?: string;
  action?: string;
  data?: { id?: string };
}

// Resultado del procesamiento de un evento, usado para decidir el patch y el
// processing_status con el que se cierra la fila de mp_webhook_events.
type WebhookOutcome =
  | { kind: 'patch'; tenantId: string; patch: TenantPatch } // aplicar patch al tenant
  | { kind: 'handled' } // el efecto ya se aplicó dentro del resolver (p. ej. promoción)
  | { kind: 'ignored' }; // evento sin efecto (estado no terminal, sin tenant, etc.)

// Cambios a aplicar al tenant según el estado de MP. `undefined` = sin cambio.
type TenantPatch = {
  plan?: string;
  subscriptionStatus: string;
  active?: boolean;
  pastDueAt?: Date | null;
  subscriptionEndsAt?: Date | null;
  pastDueReminderSentAt?: Date | null;
  pastDueFinalNoticeSentAt?: Date | null;
};

function patchForStatus(status: MpPreapprovalStatus): TenantPatch | null {
  switch (status) {
    case 'authorized':
      // Una suscripción autorizada ya no está en mora ni tiene cancelación
      // programada: limpiamos pastDueAt y subscriptionEndsAt para no dejar un
      // período de gracia o un vencimiento fantasma tras una reactivación.
      return {
        plan: 'active',
        subscriptionStatus: 'active',
        active: true,
        pastDueAt: null,
        subscriptionEndsAt: null,
        pastDueReminderSentAt: null,
        pastDueFinalNoticeSentAt: null,
      };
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
      return {
        plan: 'active',
        subscriptionStatus: 'active',
        active: true,
        pastDueAt: null,
        subscriptionEndsAt: null,
        pastDueReminderSentAt: null,
        pastDueFinalNoticeSentAt: null,
      };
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

// Resuelve el tenant de un recurso de MP: primero por el id de suscripción
// (vigente o pending en vuelo); si no matchea, fallback por external_reference
// (= tenantId) y, si el tenant no tenía id guardado, lo adjunta (recupera una
// suscripción creada en MP cuya escritura local se perdió). Devuelve el tenant
// (posiblemente con mpSubscriptionId ya actualizado en memoria) o null.
async function resolveTenantForResource(
  subscriptionId: string,
  externalReference: string | undefined,
  log: FastifyBaseLogger,
): Promise<Tenant | null> {
  const byId = await findTenantByMpSubscriptionId(subscriptionId);
  if (byId) return byId;

  if (externalReference) {
    const byRef = await findTenantById(externalReference);
    if (byRef) {
      if (!byRef.mpSubscriptionId && !byRef.mpPendingSubscriptionId) {
        await attachSubscriptionId(byRef.id, subscriptionId);
        log.info(
          { tenantId: byRef.id, subscriptionId },
          'Tenant resuelto por external_reference; id de suscripción recuperado',
        );
        return { ...byRef, mpSubscriptionId: subscriptionId };
      }
      log.info({ tenantId: byRef.id, subscriptionId }, 'Tenant resuelto por external_reference (fallback)');
      return byRef;
    }
  }
  return null;
}

// Resuelve el cambio para un evento de suscripción (preapproval): consulta el
// estado real en MP y lo mapea. No confía en el payload del webhook.
async function resolvePreapprovalPatch(
  dataId: string,
  log: FastifyBaseLogger,
): Promise<WebhookOutcome> {
  const sub = await getSubscription(dataId);
  const tenant = await resolveTenantForResource(sub.id, sub.external_reference, log);
  if (!tenant) {
    log.warn({ subscriptionId: sub.id }, 'Sin tenant para la suscripción');
    return { kind: 'ignored' };
  }

  // Evento de una preapproval SUPERSEDED: no es ni la vigente (mpSubscriptionId)
  // ni la pending en vuelo (mpPendingSubscriptionId) del tenant. Ocurre en el
  // reemplazo de tarjeta / reactivación: al promover la nueva cancelamos la vieja
  // en MP, y MP dispara un `cancelled` para ESE id viejo. Ese evento resuelve el
  // tenant por external_reference pero NO debe tocar su estado —si no, el
  // `cancelled` de la preapproval reemplazada pisa la suscripción nueva recién
  // activada y deja al tenant como cancelado mientras MP le sigue cobrando.
  // (La recuperación por external_reference deja sub.id === mpSubscriptionId, así
  // que ese caso pasa el guard; la promoción de la pending matchea el 2º término.)
  if (sub.id !== tenant.mpSubscriptionId && sub.id !== tenant.mpPendingSubscriptionId) {
    log.info(
      { tenantId: tenant.id, subscriptionId: sub.id, currentId: tenant.mpSubscriptionId, status: sub.status },
      'Evento de preapproval superseded ignorado (reemplazo/reactivación)',
    );
    return { kind: 'ignored' };
  }

  // Promoción de una pending en vuelo (cambio de tarjeta / reactivación) que MP
  // acaba de autorizar: la pending pasa a ser la suscripción vigente y se cancela
  // la anterior. `setSubscriptionActive` fija el id nuevo y limpia mp_pending_*.
  // La cancelación de la vieja es best-effort (el cron de conciliación la retoma)
  // para no arriesgar el acceso del tenant si esa llamada falla.
  if (sub.status === 'authorized' && tenant.mpPendingSubscriptionId === sub.id) {
    const oldId = tenant.mpSubscriptionId;
    await setSubscriptionActive(tenant.id, sub.id);
    if (oldId && oldId !== sub.id) {
      void cancelSubscription(oldId).catch((err) =>
        log.warn({ err, tenantId: tenant.id, oldId }, 'No se pudo cancelar la suscripción anterior tras promover la pending'),
      );
    }
    log.info({ tenantId: tenant.id, subscriptionId: sub.id }, 'Pending promovida a suscripción activa por webhook');
    return { kind: 'handled' };
  }

  // Pending EN VUELO que NO se autorizó (la promoción de arriba ya cubrió el
  // caso `authorized`). Nunca fue la suscripción vigente del tenant, así que su
  // desenlace NO debe tocar el estado real:
  //  - sigue `pending`  → el pagador no completó el checkout: esperamos (o lo
  //    libera la conciliación). Nunca exponemos 'pending' como estado del tenant.
  //  - `cancelled`/`paused` → tarjeta rechazada o cancelada en MP: liberamos la
  //    pending para que pueda reintentar, y dejamos el estado real intacto.
  // Sin esto, un primer pago rechazado (o un checkout abandonado) "cancelaba" el
  // trial / la suscripción vigente.
  if (tenant.mpPendingSubscriptionId === sub.id) {
    if (sub.status !== 'pending') {
      await clearPendingReplacement(tenant.id);
      log.info(
        { tenantId: tenant.id, subscriptionId: sub.id, status: sub.status },
        'Pending en vuelo no autorizada (rechazada/cancelada): liberada, estado real intacto',
      );
      return { kind: 'handled' };
    }
    log.info(
      { tenantId: tenant.id, subscriptionId: sub.id },
      'Pending en vuelo aún sin autorizar: esperando confirmación (sin cambios)',
    );
    return { kind: 'ignored' };
  }

  // Cancelación a fin de período: nosotros cancelamos la preapproval en MP a
  // propósito para frenar cobros, pero el tenant conserva acceso hasta
  // subscriptionEndsAt. El evento `cancelled` que dispara MP es ESPERADO: no
  // debe desactivar el acceso que preservamos (lo hace el job de expiración al
  // vencer la fecha). Ignoramos ese evento mientras el acceso siga vigente.
  if (
    sub.status === 'cancelled' &&
    tenant.subscriptionStatus === 'canceled' &&
    tenant.subscriptionEndsAt &&
    tenant.subscriptionEndsAt.getTime() > Date.now()
  ) {
    log.info(
      { tenantId: tenant.id, subscriptionEndsAt: tenant.subscriptionEndsAt.toISOString() },
      'Evento cancelled ignorado: cancelación a fin de período con acceso vigente',
    );
    return { kind: 'ignored' };
  }

  const patch = patchForStatus(sub.status);
  if (!patch) {
    log.warn({ status: sub.status, tenantId: tenant.id }, 'Estado de MP no manejado');
    return { kind: 'ignored' };
  }
  return { kind: 'patch', tenantId: tenant.id, patch };
}

// Resuelve el cambio para un cobro recurrente (authorized_payment): consulta el
// pago real en MP, ubica el tenant por su preapproval_id y mapea el resultado.
async function resolveRecurringPaymentPatch(
  dataId: string,
  log: FastifyBaseLogger,
): Promise<WebhookOutcome> {
  const ap = await getAuthorizedPayment(dataId);
  if (!ap.preapproval_id) {
    log.error({ authorizedPaymentId: ap.id }, 'authorized_payment sin preapproval_id');
    return { kind: 'ignored' };
  }
  const tenant = await resolveTenantForResource(ap.preapproval_id, ap.external_reference, log);
  if (!tenant) {
    log.warn({ subscriptionId: ap.preapproval_id }, 'Sin tenant para la suscripción');
    return { kind: 'ignored' };
  }

  // Un cobro recurrente solo aplica a la suscripción VIGENTE. Si el pago es de una
  // preapproval que no es la vigente del tenant (el primer cobro de una pending en
  // vuelo que se rechazó, o una preapproval ya reemplazada), NO tocamos el estado
  // real: el desenlace de esa pending lo gobierna su evento de preapproval, no el
  // pago. Sin esto, el primer débito rechazado de un alta nunca autorizada mandaba
  // al tenant a past_due/suspendido (y lo dejaba en un estado del que no podía
  // resuscribirse).
  if (ap.preapproval_id !== tenant.mpSubscriptionId) {
    log.info(
      {
        tenantId: tenant.id,
        preapprovalId: ap.preapproval_id,
        currentId: tenant.mpSubscriptionId,
        paymentStatus: ap.payment?.status,
      },
      'Cobro de una preapproval no vigente (pending/superseded): ignorado',
    );
    return { kind: 'ignored' };
  }

  const patch = patchForRecurringPayment(ap, tenant);
  if (!patch) return { kind: 'ignored' }; // estado de pago no terminal: sin cambios

  // En el flujo redirect nunca vemos la tarjeta: la recuperamos del pago
  // confirmado para mostrarle al cliente con qué tarjeta se cobra. Fire-and-
  // forget: implica otra llamada a MP y no debe demorar el patch de estado.
  if (ap.payment?.status === 'approved' && ap.payment.id != null) {
    void persistCardFromPayment(tenant.id, ap.payment.id, log);
  }

  if (patch.subscriptionStatus === 'past_due') {
    // Uso justo: la gracia existe para clientes con historial de pago. Si el
    // tenant nunca tuvo un cobro aprobado (sin tarjeta persistida), el rechazo
    // del PRIMER débito suspende el acceso de inmediato: sin esto, una tarjeta
    // que nunca pasó un cobro regala GRACE_DAYS de uso gratis. La UI muestra
    // "acceso suspendido, actualizá tu tarjeta" y la reactivación va por el
    // subscribe habitual (PUT de tarjeta sobre la misma preapproval).
    const hasPaidBefore = (await findPaymentMethod(tenant.id)) !== null;
    if (!hasPaidBefore) {
      log.info(
        { tenantId: tenant.id },
        'Primer débito rechazado sin pagos previos: suspensión inmediata (sin gracia)',
      );
      return {
        kind: 'patch',
        tenantId: tenant.id,
        patch: {
          plan: 'past_due',
          subscriptionStatus: 'past_due',
          active: false,
          pastDueAt: null,
        },
      };
    }

    // Pago rechazado con historial → gracia: avisamos por email (una sola vez
    // por episodio, vía claim). Fire-and-forget: no debe demorar el patch.
    void notifyPaymentFailed(tenant.id, log);
  }

  return { kind: 'patch', tenantId: tenant.id, patch };
}

// Envía el email inmediato de pago rechazado, reclamándolo primero para no
// duplicarlo en los reintentos de MP. El deadline de gracia se calcula desde el
// primer fallo (pastDueAt) + GRACE_DAYS. Best-effort: cualquier fallo se loguea.
async function notifyPaymentFailed(tenantId: string, log: FastifyBaseLogger): Promise<void> {
  try {
    if (!(await claimPastDueReminder(tenantId))) return;
    const contact = await findTenantOwnerContact(tenantId);
    if (!contact) {
      log.warn({ tenantId }, 'Sin owner para avisar pago rechazado');
      return;
    }
    const graceEndsAt = new Date(Date.now() + GRACE_DAYS * 24 * 60 * 60 * 1000);
    await sendPaymentFailedEmail(contact.email, contact.firstName, tenantId, graceEndsAt);
  } catch (err) {
    // Revertimos el claim para reintentar en el próximo evento/reintento de MP.
    await unclaimPastDueReminder(tenantId).catch(() => {});
    log.warn({ err, tenantId }, 'No se pudo enviar el aviso de pago rechazado');
  }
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

// Detecta una violación de unique constraint de Postgres (código 23505), que es
// como se manifiesta un evento duplicado contra el índice de dedupe. Drizzle
// puede envolver el PostgresError, así que revisamos el error y su `cause`.
function isUniqueViolation(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur != null; depth += 1) {
    if (typeof cur === 'object' && 'code' in cur && (cur as { code?: unknown }).code === '23505') {
      return true;
    }
    cur = typeof cur === 'object' && 'cause' in cur ? (cur as { cause?: unknown }).cause : undefined;
  }
  return false;
}

// Persiste la notificación cruda en mp_webhook_events (auditoría + dedupe).
// Devuelve el id de la fila, o 'DUPLICATE' si ya la habíamos procesado (choca
// con el índice único (topic, resource_id, mp_event_id)). Para eventos con firma
// inválida forzamos mp_event_id=null: quedan logueados pero NO ocupan el slot de
// dedupe, para que un atacante sin el secreto no pueda pre-insertar un id y
// bloquear el evento legítimo.
async function recordEvent(input: {
  mpEventId: string | null;
  topic: string | undefined;
  resourceId: string | undefined;
  signatureValid: boolean;
  payload: unknown;
  processingStatus: string;
}): Promise<string | 'DUPLICATE'> {
  try {
    const [row] = await db
      .insert(mpWebhookEvents)
      .values({
        mpEventId: input.signatureValid ? input.mpEventId : null,
        topic: input.topic ?? null,
        resourceId: input.resourceId ?? null,
        signatureValid: input.signatureValid,
        payload: input.payload,
        processingStatus: input.processingStatus,
      })
      .returning({ id: mpWebhookEvents.id });
    return row!.id;
  } catch (err) {
    if (isUniqueViolation(err)) return 'DUPLICATE';
    throw err;
  }
}

// Cierra la fila del evento con un estado TERMINAL (processed/ignored): la fila
// conserva su mp_event_id y por lo tanto ocupa el slot de dedupe, así el
// reintento de MP se corta con 200 sin reprocesar. Best-effort.
async function markEvent(
  eventRowId: string,
  status: 'processed' | 'ignored',
  errorDetail?: string,
): Promise<void> {
  await db
    .update(mpWebhookEvents)
    .set({ processingStatus: status, errorDetail: errorDetail ?? null })
    .where(eq(mpWebhookEvents.id, eventRowId))
    .catch(() => {});
}

// Marca el evento como fallido y LIBERA el slot de dedupe (mp_event_id=null): el
// fallo fue transitorio y respondemos 500, así que el reintento de MP (mismo
// mp_event_id) debe poder insertarse de nuevo y reprocesarse. Sin liberar el
// slot, el reintento chocaría con el índice único y se cortaría con 200,
// perdiendo el evento para siempre. Best-effort.
async function releaseEvent(eventRowId: string, errorDetail: string): Promise<void> {
  await db
    .update(mpWebhookEvents)
    .set({ processingStatus: 'failed', errorDetail, mpEventId: null })
    .where(eq(mpWebhookEvents.id, eventRowId))
    .catch(() => {});
}

async function handleWebhook(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const log = req.log.child({ module: 'mp-webhook' });
  const query = req.query as Record<string, string | undefined>;
  const body = (req.body ?? {}) as WebhookBody;
  // MP manda notificaciones en dos formatos y aceptamos ambos:
  //  - Webhooks v2: ?type=payment&data.id=X  + body { type, data:{id}, id:<notif> }
  //  - IPN legacy:  ?topic=payment&id=X       + body vacío
  const isIpn = query['topic'] != null;
  const topic = isIpn ? query['topic'] : body.type ?? query['type'];
  const dataId = isIpn ? query['id'] : query['data.id'] ?? body.data?.id;
  // id de notificación para dedupe: en IPN no hay uno estable (query.id es el
  // recurso), así que queda null (cae a la idempotencia por estado).
  const mpEventId = body.id != null ? String(body.id) : isIpn ? null : query['id'] ?? null;
  const signatureValid = isValidSignature(req, dataId, log);

  // Log crudo + dedupe. Si es un reintento ya procesado, cortamos con 200.
  let eventRowId: string;
  try {
    const recorded = await recordEvent({
      mpEventId,
      topic,
      resourceId: dataId,
      signatureValid,
      payload: body,
      processingStatus: signatureValid ? 'received' : 'ignored',
    });
    if (recorded === 'DUPLICATE') {
      log.info({ topic, resourceId: dataId }, 'Evento duplicado: ya procesado, ignorado');
      return reply.status(200).send({ received: true });
    }
    eventRowId = recorded;
  } catch (err) {
    // No pudimos ni registrar el evento (DB caída): 500 para que MP reintente.
    log.error({ err, topic }, 'No se pudo registrar el evento de webhook: MP reintentará');
    return reply.status(500).send({ received: false });
  }

  if (!signatureValid) {
    log.warn('Firma inválida, ausente o vencida: evento rechazado');
    return reply.status(401).send({ received: false });
  }

  if (!dataId) {
    log.warn('Evento sin data.id: ignorado');
    await markEvent(eventRowId, 'ignored');
    return reply.status(200).send({ received: true });
  }

  try {
    // No confiamos en el payload: consultamos el recurso real en MP según el tipo.
    let outcome: WebhookOutcome;
    switch (topic) {
      case 'subscription_preapproval':
        outcome = await resolvePreapprovalPatch(dataId, log);
        break;
      case 'subscription_authorized_payment':
        outcome = await resolveRecurringPaymentPatch(dataId, log);
        break;
      default:
        await markEvent(eventRowId, 'ignored');
        return reply.status(200).send({ received: true });
    }

    if (outcome.kind === 'patch') {
      // Idempotente: el patch fija valores absolutos derivados del estado actual.
      await applyTenantPatch(outcome.tenantId, outcome.patch, log);
    }
    await markEvent(eventRowId, outcome.kind === 'ignored' ? 'ignored' : 'processed');
    return reply.status(200).send({ received: true });
  } catch (err) {
    // 500 para que MP reintente: un fallo transitorio (API de MP caída, DB)
    // no debe perder el evento — un `cancelled` perdido dejaría al tenant activo
    // para siempre. `releaseEvent` libera el slot de dedupe para que el reintento
    // se reprocese; los patches son idempotentes, así que reintentar es seguro.
    log.error({ err, topic }, 'Error procesando webhook: MP reintentará');
    await releaseEvent(eventRowId, err instanceof Error ? err.message : String(err));
    return reply.status(500).send({ received: false });
  }
}

// Endpoint público (sin auth ni resolveTenant). Registrar fuera del grupo /api/v1.
export async function mercadopagoWebhookRoutes(app: FastifyInstance): Promise<void> {
  app.post('/webhooks/mercadopago', handleWebhook);
}
