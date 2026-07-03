import type { FastifyBaseLogger } from 'fastify';
import type { Tenant } from '../../db/global/schema.js';
import { config } from '../../config/index.js';
import { Errors } from '../../lib/errors.js';
import { createPendingSubscription, cancelSubscription, getSubscription } from './mp.client.js';
import {
  setCanceled,
  setCanceledAtPeriodEnd,
  setSubscriptionPending,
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

// Inicia (o reactiva) la suscripción con el flujo de checkout de MercadoPago.
// Crea una preapproval `pending` sin medio de pago y devuelve el `initPoint` al
// que el frontend redirige: el pagador inicia sesión en su cuenta de MP y
// autoriza el débito recurrente. La activación (pending → active) la confirma
// el webhook tras el primer cobro. `userId` identifica al titular cuyo email se
// usa como payer_email de la preapproval.
//
// Casos cubiertos con el mismo endpoint:
//  - Alta nueva (trial/expired/canceled): crea la preapproval y redirige.
//  - Reactivación (past_due/paused): cancela la preapproval anterior en MP para
//    no dejar dos suscripciones cobrando, luego crea una nueva y redirige.
export async function subscribe(
  tenant: Tenant,
  userId: string,
  log: FastifyBaseLogger,
): Promise<{ initPoint: string }> {
  // Cancelación a fin de período: sigue con plan 'active' y acceso vigente, pero
  // subscriptionStatus 'canceled'. Reactivar acá es un alta nueva (la preapproval
  // anterior ya se canceló en MP al cancelar), no una reactivación con re-cancel.
  const isScheduledCancel = tenant.subscriptionStatus === 'canceled' && tenant.plan === 'active';
  const isNew = SUBSCRIBABLE_PLANS.has(tenant.plan) || isScheduledCancel;
  const isReactivation = REACTIVATABLE_PLANS.has(tenant.plan) && !!tenant.mpSubscriptionId;
  if (!isNew && !isReactivation) {
    throw Errors.conflict('El consultorio ya tiene una suscripción activa', 'ALREADY_SUBSCRIBED');
  }

  const payerEmail = await findUserEmail(userId);
  if (!payerEmail || !isValidEmail(payerEmail)) {
    throw Errors.badRequest('Tu cuenta no tiene un email válido para procesar el pago', 'INVALID_PAYER_EMAIL');
  }

  // Reactivación: cancelamos la preapproval anterior antes de crear la nueva.
  // Best-effort —si ya estaba cancelada en MP no debe frenar el alta nueva—,
  // pero logueamos el fallo porque podría dejar una suscripción cobrando.
  if (isReactivation) {
    try {
      await cancelSubscription(tenant.mpSubscriptionId!);
    } catch (err) {
      log.warn(
        { err, tenantId: tenant.id, subscriptionId: tenant.mpSubscriptionId },
        'No se pudo cancelar la suscripción anterior al reactivar',
      );
    }
  }

  const { subscriptionId, initPoint } = await createPendingSubscription(tenant.id, payerEmail);

  // Guardamos el id ya como pending: el webhook resuelve el tenant por este id
  // cuando MP confirme el pago. El acceso se habilita recién al pasar a active.
  await setSubscriptionPending(tenant.id, subscriptionId);
  log.info(
    { tenantId: tenant.id, subscriptionId, reactivation: isReactivation },
    'Suscripción iniciada (checkout redirect)',
  );
  return { initPoint };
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
      }
    } catch (err) {
      log.warn({ err, tenantId: tenant.id }, 'No se pudo leer next_payment_date al cancelar');
    }
  }

  // Cancelamos en MP primero: garantiza cero cobros futuros (grabar local antes
  // arriesgaría marcar "cancelado" mientras MP sigue cobrando si esta llamada
  // falla). Al cancelar, MP dispara un webhook `cancelled`; el estado local que
  // grabamos a continuación hace que ese evento se reconozca como cancelación a
  // fin de período y no toque el acceso (ver guard en webhook.ts).
  await cancelSubscription(tenant.mpSubscriptionId);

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
    paymentMethod: pm
      ? { brand: pm.brand, lastFour: pm.lastFour, expMonth: pm.expMonth, expYear: pm.expYear }
      : null,
  };
}
