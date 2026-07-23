import type { FastifyBaseLogger } from 'fastify';
import type { Tenant } from '../../db/global/schema.js';
import { config } from '../../config/index.js';
import { Errors } from '../../lib/errors.js';
import {
  createPendingSubscription,
  cancelSubscription,
  getSubscription,
} from './mp.client.js';
import {
  setCanceled,
  setCanceledAtPeriodEnd,
  setSubscriptionActive,
  setPendingReplacement,
  clearPendingReplacement,
  findPaymentMethod,
  findUserEmail,
} from './repository.js';

import { GRACE_DAYS } from './constants.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Planes desde los que un tenant puede iniciar una suscripción nueva.
const SUBSCRIBABLE_PLANS = new Set(['trial', 'expired', 'canceled']);
// Planes con una suscripción existente que el tenant reactiva. En el flujo
// redirect no reutilizamos la preapproval anterior: cancelamos la vieja y
// creamos una nueva `pending`, así el cobro queda ligado a un único id.
const REACTIVATABLE_PLANS = new Set(['past_due', 'paused']);

// Valida que el email tenga formato usable por MP: un `@` y un punto posterior.
function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Resultado común de iniciar/reactivar: `pending` con un init_point al que
// redirigir al pagador, o `active` si la pending en vuelo ya estaba autorizada.
export type PendingResult = { status: 'pending' | 'active'; initPoint?: string };

// Resuelve el email del pagador para MP. El pagador puede indicar un email
// distinto al de su cuenta mikangu (es el email con el que va a completar el
// checkout de MP y DEBE coincidir); si no indica ninguno, usamos el de su
// cuenta. Se valida el formato en ambos casos.
async function resolvePayerEmail(payerEmailInput: string | undefined, userId: string): Promise<string> {
  const provided = payerEmailInput?.trim();
  if (provided) {
    if (!isValidEmail(provided)) {
      throw Errors.badRequest('El email de Mercado Pago no es válido', 'INVALID_PAYER_EMAIL');
    }
    return provided;
  }
  const userEmail = await findUserEmail(userId);
  if (!userEmail || !isValidEmail(userEmail)) {
    throw Errors.badRequest('Tu cuenta no tiene un email válido para procesar el pago', 'INVALID_PAYER_EMAIL');
  }
  return userEmail;
}

// Promociona una pending ya autorizada a suscripción vigente y cancela la
// anterior si la había (reemplazo). `setSubscriptionActive` fija la pending como
// vigente y limpia mp_pending_*; la cancelación de la vieja es best-effort (si
// falla, el cron de conciliación la retoma) para no bloquear el acceso.
async function finalizeAuthorizedPending(
  tenant: Tenant,
  pendingId: string,
  log: FastifyBaseLogger,
): Promise<void> {
  const oldId = tenant.mpPendingSubscriptionId === pendingId ? tenant.mpSubscriptionId : null;
  await setSubscriptionActive(tenant.id, pendingId);
  if (oldId && oldId !== pendingId) {
    void cancelSubscription(oldId).catch((err) =>
      log.warn({ err, tenantId: tenant.id, oldId }, 'No se pudo cancelar la suscripción anterior tras promover la pending'),
    );
  }
}

// Núcleo del flujo hosteado: garantiza una preapproval `pending` con init_point
// para redirigir al pagador, con idempotencia sobre la pending "en vuelo".
//
// La pending SIEMPRE queda "en vuelo" en `mp_pending_subscription_id` sin tocar
// el estado real del tenant (trial / canceled / active-vigente): no forzamos
// `subscription_status='pending'` al crearla. El estado del tenant solo cambia
// cuando MP confirma la autorización por webhook (o lo levanta la conciliación).
// Así, si el pagador abandona el checkout, el estado real nunca se ensucia y no
// queda un "pending" fantasma.
//
// Si ya había una pending en vuelo con el MISMO email: si en MP sigue `pending`
// se reutiliza su init_point; si ya está `authorized`, se promociona y se
// devuelve `active`. Si el email cambió (o la pending no es reutilizable), se
// cancela la vieja y se crea una nueva.
async function ensurePending(
  tenant: Tenant,
  payerEmail: string,
  log: FastifyBaseLogger,
): Promise<PendingResult> {
  const inFlightPendingId = tenant.mpPendingSubscriptionId;

  if (inFlightPendingId) {
    const sameEmail = !tenant.mpPendingPayerEmail || tenant.mpPendingPayerEmail === payerEmail;
    if (sameEmail) {
      const sub = await getSubscription(inFlightPendingId).catch(() => null);
      if (sub?.status === 'authorized') {
        await finalizeAuthorizedPending(tenant, inFlightPendingId, log);
        log.info({ tenantId: tenant.id, subscriptionId: inFlightPendingId }, 'Pending en vuelo ya autorizada: activada');
        return { status: 'active' };
      }
      if (sub?.status === 'pending' && sub.init_point) {
        log.info({ tenantId: tenant.id, subscriptionId: inFlightPendingId }, 'Reutilizando init_point de la pending en vuelo');
        return { status: 'pending', initPoint: sub.init_point };
      }
    }
    // Email distinto, o pending no reutilizable (cancelled/paused/sin init_point):
    // cancelamos la vieja pending para no dejar preapprovals huérfanas y creamos
    // una nueva más abajo.
    await cancelSubscription(inFlightPendingId).catch((err) =>
      log.warn({ err, tenantId: tenant.id, pendingId: inFlightPendingId }, 'No se pudo cancelar la pending previa'),
    );
  }

  const { subscriptionId, initPoint } = await createPendingSubscription(tenant.id, payerEmail);
  // Alta nueva, reactivación o cambio de tarjeta: todas guardan la pending en
  // vuelo sin tocar el estado vigente. El webhook `authorized` la promociona.
  await setPendingReplacement(tenant.id, subscriptionId, payerEmail);
  log.info({ tenantId: tenant.id, subscriptionId }, 'Preapproval pending creada; redirigiendo al checkout de MP');
  return { status: 'pending', initPoint };
}

// Inicia (o reactiva) la suscripción con checkout hosteado de MercadoPago: crea
// una preapproval `pending` SIN tarjeta y devuelve el init_point al que el
// frontend redirige al pagador para que cargue la tarjeta en el sitio de MP. La
// app nunca ve datos ni token de tarjeta. La confirmación de cada cobro llega
// por webhook; el acceso se habilita al pasar la suscripción a `active`.
//
// `payerEmail` (opcional) es el email con el que el pagador va a completar el
// checkout de MP (puede diferir de su email de mikangu, pero DEBE coincidir con el
// que use en MP); si no se indica, se usa el de su cuenta.
//
// Casos cubiertos con el mismo endpoint:
//  - Alta nueva (trial/expired/canceled/cancelada-a-fin-de-período): la pending
//    queda como suscripción del tenant (mode 'new').
//  - Reactivación (past_due/paused): la pending queda "en vuelo" sin cortar la
//    suscripción vigente; el webhook la promociona y cancela la vieja al
//    autorizarse (mode 'replacement').
export async function subscribe(
  tenant: Tenant,
  userId: string,
  payerEmailInput: string | undefined,
  log: FastifyBaseLogger,
): Promise<PendingResult> {
  // Cancelación a fin de período: sigue con plan 'active' y acceso vigente, pero
  // subscriptionStatus 'canceled'. Reactivar acá es un alta nueva (la preapproval
  // anterior ya se canceló en MP al cancelar).
  const isScheduledCancel = tenant.subscriptionStatus === 'canceled' && tenant.plan === 'active';
  const isNew = SUBSCRIBABLE_PLANS.has(tenant.plan) || isScheduledCancel;
  const isReactivation = REACTIVATABLE_PLANS.has(tenant.plan) && !!tenant.mpSubscriptionId;
  if (!isNew && !isReactivation) {
    throw Errors.conflict('El consultorio ya tiene una suscripción activa', 'ALREADY_SUBSCRIBED');
  }

  const payerEmail = await resolvePayerEmail(payerEmailInput, userId);
  return ensurePending(tenant, payerEmail, log);
}

// Cambia la tarjeta del débito con la suscripción activa (tarjeta por vencer,
// robo, etc.): crea una nueva preapproval `pending` en vuelo y devuelve el
// init_point; al autorizarse en MP, el webhook la promociona y cancela la vieja.
// Solo tiene sentido con una suscripción vigente; past_due/paused reactivan vía
// subscribe.
export async function updatePaymentMethod(
  tenant: Tenant,
  payerEmailInput: string | undefined,
  userId: string,
  log: FastifyBaseLogger,
): Promise<PendingResult> {
  if (!tenant.mpSubscriptionId || tenant.subscriptionStatus !== 'active') {
    throw Errors.conflict('No hay una suscripción activa para actualizar', 'NO_SUBSCRIPTION');
  }
  const payerEmail = await resolvePayerEmail(payerEmailInput, userId);
  return ensurePending(tenant, payerEmail, log);
}

// Cancela la suscripción "a fin de período": cancela la preapproval en MP (cero
// cobros futuros) pero el tenant conserva el acceso hasta el fin del período que
// ya pagó (next_payment_date). Devuelve esa fecha para mostrarla al usuario.
// Si no hay período pago pendiente (p. ej. cancelar durante past_due, o MP no
// devuelve next_payment_date), el corte es inmediato.
export async function cancel(
  tenant: Tenant,
  role: string,
  log: FastifyBaseLogger,
): Promise<{ ok: boolean; accessUntil: string | null }> {
  if (role !== 'owner') {
    throw Errors.forbidden('Solo el owner puede cancelar la suscripción', 'INSUFFICIENT_ROLE');
  }
  if (!tenant.mpSubscriptionId) {
    throw Errors.conflict('No hay una suscripción activa para cancelar', 'NO_SUBSCRIPTION');
  }

  // "A fin de período" solo aplica a una suscripción realmente activa: honramos
  // el período ya pagado. Si el tenant no está activo (past_due, ya cancelada,
  // estado inconsistente), no corresponde regalar acceso → corte inmediato.
  const canPeriodEnd = tenant.subscriptionStatus === 'active';

  // Leemos el fin del período pago ANTES de cancelar (cancelar borra
  // next_payment_date). Best-effort: si falla, caemos a corte inmediato.
  let periodEnd: Date | null = null;
  if (canPeriodEnd) {
    try {
      const sub = await getSubscription(tenant.mpSubscriptionId);
      const next = sub.next_payment_date ? new Date(sub.next_payment_date) : null;
      if (next && !Number.isNaN(next.getTime()) && next.getTime() > Date.now()) {
        periodEnd = next;
      } else {
        // next_payment_date puede apuntar al pasado durante la ventana en que
        // MP ya debitó la cuota pero todavía no corrió la fecha (minutos tras
        // el cobro). Si hubo al menos un cobro, honramos igual el período
        // pagado: último cobro + 1 mes.
        const charged = sub.summarized?.charged_quantity ?? 0;
        const lastCharged = sub.summarized?.last_charged_date
          ? new Date(sub.summarized.last_charged_date)
          : null;
        if (charged > 0 && lastCharged && !Number.isNaN(lastCharged.getTime())) {
          const paidUntil = new Date(lastCharged);
          paidUntil.setMonth(paidUntil.getMonth() + 1);
          if (paidUntil.getTime() > Date.now()) {
            periodEnd = paidUntil;
          }
        }
      }
    } catch (err) {
      log.warn({ err, tenantId: tenant.id }, 'No se pudo leer el período pagado al cancelar');
    }
  }

  // Cancelamos en MP primero: garantiza cero cobros futuros (grabar local antes
  // arriesgaría marcar "cancelado" mientras MP sigue cobrando si esta llamada
  // falla). Al cancelar, MP dispara un webhook `cancelled`; el estado local que
  // grabamos a continuación hace que ese evento se reconozca como cancelación a
  // fin de período y no toque el acceso (ver guard en webhook.ts).
  await cancelSubscription(tenant.mpSubscriptionId);

  // Si había una pending de reemplazo en vuelo (cambio de tarjeta a medio hacer),
  // la cancelamos también para no dejar una preapproval que luego se autorice y
  // reactive al tenant. Best-effort + limpieza del estado local.
  if (tenant.mpPendingSubscriptionId) {
    await cancelSubscription(tenant.mpPendingSubscriptionId).catch((err) =>
      log.warn({ err, tenantId: tenant.id }, 'No se pudo cancelar la pending en vuelo al cancelar'),
    );
    await clearPendingReplacement(tenant.id);
  }

  if (periodEnd) {
    await setCanceledAtPeriodEnd(tenant.id, periodEnd);
    log.info(
      { tenantId: tenant.id, accessUntil: periodEnd.toISOString() },
      'Suscripción cancelada a fin de período',
    );
    return { ok: true, accessUntil: periodEnd.toISOString() };
  }

  await setCanceled(tenant.id);
  log.info({ tenantId: tenant.id }, 'Suscripción cancelada (corte inmediato)');
  return { ok: true, accessUntil: null };
}

export interface PaymentMethodView {
  brand: string | null;
  lastFour: string | null;
  expMonth: number | null;
  expYear: number | null;
}

export async function getStatus(tenant: Tenant): Promise<{
  plan: string;
  subscriptionStatus: string | null;
  trialEndsAt: Date | null;
  daysLeft: number;
  gracePeriodEndsAt: Date | null;
  subscriptionEndsAt: Date | null;
  planAmount: number;
  graceDays: number;
  paymentMethod: PaymentMethodView | null;
}> {
  const daysLeft = tenant.trialEndsAt
    ? Math.max(0, Math.ceil((tenant.trialEndsAt.getTime() - Date.now()) / MS_PER_DAY))
    : 0;

  const gracePeriodEndsAt = tenant.pastDueAt
    ? new Date(tenant.pastDueAt.getTime() + GRACE_DAYS * MS_PER_DAY)
    : null;

  const pm = await findPaymentMethod(tenant.id);

  return {
    plan: tenant.plan,
    subscriptionStatus: tenant.subscriptionStatus,
    trialEndsAt: tenant.trialEndsAt,
    daysLeft,
    gracePeriodEndsAt,
    // Fecha hasta la que conserva acceso tras cancelar (null si no canceló a fin
    // de período). El front muestra "acceso hasta X".
    subscriptionEndsAt: tenant.subscriptionEndsAt,
    // Monto mensual real (env), para que el front no hardcodee el precio.
    planAmount: config.mpPlanAmountArs,
    // Días de gracia tras un pago rechazado, para que el front no lo hardcodee.
    graceDays: GRACE_DAYS,
    paymentMethod: pm
      ? { brand: pm.brand, lastFour: pm.lastFour, expMonth: pm.expMonth, expYear: pm.expYear }
      : null,
  };
}
