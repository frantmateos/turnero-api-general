import type { FastifyBaseLogger } from 'fastify';
import type { Tenant } from '../../db/global/schema.js';
import { config } from '../../config/index.js';
import { Errors } from '../../lib/errors.js';
import {
  createSubscription,
  updateSubscriptionCard,
  cancelSubscription,
  getSubscription,
} from './mp.client.js';
import {
  setCanceled,
  setCanceledAtPeriodEnd,
  setSubscriptionActive,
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

// Inicia (o reactiva) la suscripción con una tarjeta tokenizada in-page: el
// frontend envía el card token generado por el Brick y MP autoriza el débito
// recurrente contra esa tarjeta, sin login ni cuenta de MercadoPago del pagador.
// `payer_email` (del usuario autenticado) es solo referencia del pagador.
//
// Casos cubiertos con el mismo endpoint:
//  - Alta nueva (trial/expired/canceled): crea una preapproval `authorized` con
//    la tarjeta. Si MP responde authorized, el acceso se habilita al instante
//    (el webhook lo re-confirma de forma idempotente); si responde pending,
//    queda a la espera del webhook.
//  - Reactivación (past_due/paused): actualiza la tarjeta de la MISMA
//    preapproval (PUT). MP reintenta los cobros pendientes con la tarjeta nueva
//    y no quedan suscripciones huérfanas.
export async function subscribe(
  tenant: Tenant,
  userId: string,
  cardToken: string,
  log: FastifyBaseLogger,
): Promise<{ status: 'active' | 'pending' }> {
  // Cancelación a fin de período: sigue con plan 'active' y acceso vigente, pero
  // subscriptionStatus 'canceled'. Reactivar acá es un alta nueva (la preapproval
  // anterior ya se canceló en MP al cancelar), no una actualización de tarjeta.
  const isScheduledCancel = tenant.subscriptionStatus === 'canceled' && tenant.plan === 'active';
  const isNew = SUBSCRIBABLE_PLANS.has(tenant.plan) || isScheduledCancel;
  const isReactivation = REACTIVATABLE_PLANS.has(tenant.plan) && !!tenant.mpSubscriptionId;
  if (!isNew && !isReactivation) {
    throw Errors.conflict('El consultorio ya tiene una suscripción activa', 'ALREADY_SUBSCRIBED');
  }

  if (isReactivation) {
    const { status } = await updateSubscriptionCard(tenant.mpSubscriptionId!, cardToken);
    if (status === 'authorized') {
      await setSubscriptionActive(tenant.id, tenant.mpSubscriptionId!);
      log.info(
        { tenantId: tenant.id, subscriptionId: tenant.mpSubscriptionId },
        'Suscripción reactivada con tarjeta nueva',
      );
      return { status: 'active' };
    }
    // MP quedó procesando la verificación: el webhook confirmará el resultado.
    await setSubscriptionPending(tenant.id, tenant.mpSubscriptionId!);
    log.info(
      { tenantId: tenant.id, subscriptionId: tenant.mpSubscriptionId, mpStatus: status },
      'Reactivación pendiente de confirmación de MP',
    );
    return { status: 'pending' };
  }

  const payerEmail = await findUserEmail(userId);
  if (!payerEmail || !isValidEmail(payerEmail)) {
    throw Errors.badRequest('Tu cuenta no tiene un email válido para procesar el pago', 'INVALID_PAYER_EMAIL');
  }

  const { subscriptionId, status } = await createSubscription(tenant.id, payerEmail, cardToken);

  if (status === 'authorized') {
    await setSubscriptionActive(tenant.id, subscriptionId);
    log.info({ tenantId: tenant.id, subscriptionId }, 'Suscripción creada y autorizada');
    return { status: 'active' };
  }

  // Guardamos el id como pending: el webhook resuelve el tenant por este id
  // cuando MP confirme el pago. El acceso se habilita recién al pasar a active.
  await setSubscriptionPending(tenant.id, subscriptionId);
  log.info(
    { tenantId: tenant.id, subscriptionId, mpStatus: status },
    'Suscripción creada, pendiente de confirmación de MP',
  );
  return { status: 'pending' };
}

// Cambia la tarjeta del débito con la suscripción activa (tarjeta por vencer,
// robo, etc.). Misma preapproval, tarjeta nueva. Solo tiene sentido con una
// suscripción vigente; los estados past_due/paused reactivan vía subscribe.
export async function updatePaymentMethod(
  tenant: Tenant,
  cardToken: string,
  log: FastifyBaseLogger,
): Promise<{ ok: boolean }> {
  if (!tenant.mpSubscriptionId || tenant.subscriptionStatus !== 'active') {
    throw Errors.conflict('No hay una suscripción activa para actualizar', 'NO_SUBSCRIPTION');
  }
  await updateSubscriptionCard(tenant.mpSubscriptionId, cardToken);
  log.info(
    { tenantId: tenant.id, subscriptionId: tenant.mpSubscriptionId },
    'Tarjeta de la suscripción actualizada',
  );
  return { ok: true };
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
