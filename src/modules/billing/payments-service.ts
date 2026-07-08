import type { FastifyBaseLogger } from 'fastify';
import type { Tenant } from '../../db/global/schema.js';
import { config } from '../../config/index.js';
import { Errors } from '../../lib/errors.js';
import { sendPaymentFailedEmail } from '../../lib/email.js';
import { GRACE_DAYS } from './constants.js';
import { mpPaymentsProvider, removeOldCard, normalizeChargeResult, type ChargeResult } from './provider.js';
import { getPaymentById } from './mp-payments.client.js';
import {
  approvedDecision,
  recurringRejectedDecision,
  type DunningKind,
} from './state-machine.js';
import {
  findUserContact,
  findTenantOwnerContact,
  claimPastDueReminder,
  unclaimPastDueReminder,
  applyTenantChargePatch,
  setCardRefs,
  recordCharge,
  updateChargeByPaymentId,
  findChargeStatusByPaymentId,
  findTenantById,
  upsertPaymentMethod,
} from './repository.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Clave de idempotencia de un cobro recurrente: única por (tenant, vencimiento).
// Como cada reintento mueve nextChargeAt a un valor nuevo, la clave cambia sola
// por intento; y un cobro aprobado avanza el vencimiento +1 mes → nueva clave el
// período siguiente. Se usa también como X-Idempotency-Key hacia MP (double-run
// safe: MP devuelve el mismo pago).
function recurringIdempotencyKey(tenantId: string, dueAt: Date): string {
  return `mit:${tenantId}:${dueAt.toISOString()}`;
}

// Dispara el dunning correspondiente (best-effort). Reclama el aviso una sola vez
// por episodio (pastDueReminderSentAt). Reusa el email de pago rechazado.
async function triggerDunning(
  tenantId: string,
  dunning: DunningKind,
  log: FastifyBaseLogger,
): Promise<void> {
  if (dunning === 'none') return;
  try {
    if (!(await claimPastDueReminder(tenantId))) return;
    const contact = await findTenantOwnerContact(tenantId);
    if (!contact) {
      log.warn({ tenantId }, 'Sin owner para avisar cobro rechazado');
      return;
    }
    const graceEndsAt = new Date(Date.now() + GRACE_DAYS * MS_PER_DAY);
    await sendPaymentFailedEmail(contact.email, contact.firstName, tenantId, graceEndsAt);
  } catch (err) {
    await unclaimPastDueReminder(tenantId).catch(() => {});
    log.warn({ err, tenantId }, 'No se pudo enviar el aviso de cobro rechazado');
  }
}

// Aplica el resultado de un cobro RECURRENTE al tenant (state machine + dunning).
// Idempotente vía recordCharge. Usado por el cron y por el webhook.
export async function applyRecurringResult(
  tenant: Tenant,
  result: ChargeResult,
  dueAt: Date,
  idempotencyKey: string,
  log: FastifyBaseLogger,
): Promise<void> {
  const inserted = await recordCharge({
    tenantId: tenant.id,
    mpPaymentId: result.paymentId,
    amount: config.mpPlanAmountArs,
    periodStart: dueAt,
    status: result.status,
    statusDetail: result.statusDetail,
    kind: 'recurring',
    idempotencyKey,
  });
  if (!inserted) {
    log.info({ tenantId: tenant.id, idempotencyKey }, 'Cobro ya registrado (idempotencia): sin cambios');
    return;
  }

  const now = new Date();
  if (result.status === 'approved') {
    await applyTenantChargePatch(tenant.id, approvedDecision(now, tenant.nextChargeAt).patch);
    log.info({ tenantId: tenant.id, paymentId: result.paymentId }, 'Cobro recurrente aprobado');
    return;
  }
  if (result.status === 'in_process') {
    // Sin cambio de estado: el webhook confirmará approved/rejected.
    log.info({ tenantId: tenant.id, paymentId: result.paymentId }, 'Cobro recurrente en proceso');
    return;
  }
  // rejected
  const decision = recurringRejectedDecision(result, now, {
    pastDueAt: tenant.pastDueAt,
    billingRetryCount: tenant.billingRetryCount,
  });
  await applyTenantChargePatch(tenant.id, decision.patch);
  await triggerDunning(tenant.id, decision.dunning, log);
  log.info(
    { tenantId: tenant.id, statusDetail: result.statusDetail, dunning: decision.dunning },
    'Cobro recurrente rechazado: past_due',
  );
}

// Confirma un pago desde el webhook (topic `payment`): relee el pago real,
// resuelve el tenant por metadata.tenant_id, actualiza la fila de billing_charges
// y aplica la máquina de estados. Cubre la confirmación asíncrona de 3DS
// (in_process → approved/rejected) y cambios de estado tardíos. Idempotente:
// approvedDecision/recurringRejectedDecision fijan valores absolutos.
export async function confirmPayment(paymentId: string, log: FastifyBaseLogger): Promise<void> {
  const payment = await getPaymentById(paymentId);
  const tenantId = typeof payment.metadata?.tenant_id === 'string' ? payment.metadata.tenant_id : null;
  const kind = typeof payment.metadata?.kind === 'string' ? payment.metadata.kind : null;
  if (!tenantId) {
    log.warn({ paymentId }, 'Pago sin metadata.tenant_id: ignorado');
    return;
  }
  const tenant = await findTenantById(tenantId);
  if (!tenant) {
    log.warn({ paymentId, tenantId }, 'Sin tenant para el pago');
    return;
  }

  const result = normalizeChargeResult(payment);

  // Idempotencia: si el cobro ya quedó en un estado terminal (resuelto
  // sincrónicamente en el alta/cron, o por un webhook previo), el webhook es
  // redundante → solo refrescamos la fila y NO re-aplicamos la máquina de estados
  // (evita, p. ej., empujar next_charge_at otro mes). Solo actuamos ante una
  // transición real (in_process → approved/rejected).
  const prevStatus = await findChargeStatusByPaymentId(String(payment.id));
  await updateChargeByPaymentId(String(payment.id), result.status, result.statusDetail);
  if (prevStatus === 'approved' || prevStatus === 'rejected') {
    log.info({ tenantId, paymentId, prevStatus }, 'Pago ya resuelto: webhook idempotente, sin cambios');
    return;
  }

  const now = new Date();
  if (result.status === 'approved') {
    await applyTenantChargePatch(tenant.id, approvedDecision(now, tenant.nextChargeAt).patch);
    log.info({ tenantId, paymentId }, 'Pago confirmado aprobado por webhook');
    return;
  }
  if (result.status === 'in_process') return; // sigue pendiente

  // rejected: en alta no se otorga acceso (el front ya lo maneja); en recurrente
  // aplica gracia/dunning.
  if (kind === 'recurring') {
    const decision = recurringRejectedDecision(result, now, {
      pastDueAt: tenant.pastDueAt,
      billingRetryCount: tenant.billingRetryCount,
    });
    await applyTenantChargePatch(tenant.id, decision.patch);
    await triggerDunning(tenant.id, decision.dunning, log);
  }
  log.info({ tenantId, paymentId, statusDetail: result.statusDetail }, 'Pago rechazado confirmado por webhook');
}

// Cobra a un tenant vencido (MIT, desde el cron). No lanza: cualquier error de MP
// se loguea y se reintentará en la próxima corrida.
export async function chargeDueTenant(tenant: Tenant, log: FastifyBaseLogger): Promise<void> {
  if (!tenant.mpCustomerId || !tenant.mpCardId) return;
  const dueAt = tenant.nextChargeAt ?? new Date();
  const idempotencyKey = recurringIdempotencyKey(tenant.id, dueAt);
  const contact = await findTenantOwnerContact(tenant.id);
  if (!contact) {
    log.warn({ tenantId: tenant.id }, 'Sin owner para el cobro recurrente');
    return;
  }
  try {
    const result = await mpPaymentsProvider.chargeRecurring({
      tenantId: tenant.id,
      customerId: tenant.mpCustomerId,
      cardId: tenant.mpCardId,
      email: contact.email,
      amount: config.mpPlanAmountArs,
      idempotencyKey,
    });
    await applyRecurringResult(tenant, result, dueAt, idempotencyKey, log);
  } catch (err) {
    log.error({ err, tenantId: tenant.id }, 'Error cobrando al tenant: se reintenta en la próxima corrida');
  }
}

// Paso 1 del alta y del cambio de tarjeta: guarda (o reemplaza) la tarjeta bajo el
// customer del pagador y persiste las referencias. Devuelve el cardId para que el
// front genere el token de cobro (tarjeta guardada + CVV) del paso 2, y un flag
// chargeRequired que indica si hace falta cobrar (alta o recuperación de mora) o
// si alcanza con reemplazar la tarjeta (tenant activo cambiando de medio de pago).
export async function saveCardStep(
  tenant: Tenant,
  userId: string,
  input: { cardToken: string },
  log: FastifyBaseLogger,
): Promise<{ cardId: string; chargeRequired: boolean }> {
  const contact = await findUserContact(userId);
  if (!contact || !isValidEmail(contact.email)) {
    throw Errors.badRequest('Tu cuenta no tiene un email válido para procesar el pago', 'INVALID_PAYER_EMAIL');
  }

  const oldCardId = tenant.mpCardId;
  const prepared = await mpPaymentsProvider.prepareCard({
    email: contact.email,
    cardToken: input.cardToken,
  });
  await setCardRefs(tenant.id, prepared.customerId, prepared.cardId);
  await upsertPaymentMethod(tenant.id, prepared.cardInfo);
  if (oldCardId && oldCardId !== prepared.cardId) {
    void removeOldCard(prepared.customerId, oldCardId).catch((err) =>
      log.warn({ err, tenantId: tenant.id }, 'No se pudo borrar la tarjeta anterior'),
    );
  }

  // Un tenant activo que cambia de tarjeta no necesita cobro; el resto (alta,
  // mora, cancelado que revive) sí, para (re)activar el acceso.
  const chargeRequired = tenant.subscriptionStatus !== 'active';
  log.info({ tenantId: tenant.id, chargeRequired }, 'Tarjeta guardada');
  return { cardId: prepared.cardId, chargeRequired };
}

// Paso 2: cobra con la tarjeta guardada + CVV (tokenB). Cubre el alta (activa el
// acceso) y la recuperación de un tenant en mora. Requiere haber guardado la
// tarjeta antes (saveCardStep). Un cobro rechazado NO es un error de la API: se
// refleja en el `status` (el front muestra el mensaje y ofrece reintentar).
export async function chargeStep(
  tenant: Tenant,
  userId: string,
  input: { chargeToken: string; deviceId?: string; dni?: string },
  log: FastifyBaseLogger,
): Promise<{ status: 'active' | 'pending' | 'rejected'; recovered: boolean; threeDsUrl?: string | null }> {
  if (tenant.subscriptionStatus === 'active') {
    throw Errors.conflict('El consultorio ya tiene una suscripción activa', 'ALREADY_SUBSCRIBED');
  }
  if (!tenant.mpCustomerId || !tenant.mpCardId) {
    throw Errors.badRequest('Primero cargá una tarjeta', 'NO_CARD_ON_FILE');
  }
  const contact = await findUserContact(userId);
  if (!contact || !isValidEmail(contact.email)) {
    throw Errors.badRequest('Tu cuenta no tiene un email válido para procesar el pago', 'INVALID_PAYER_EMAIL');
  }

  const amount = config.mpPlanAmountArs;
  const now = new Date();
  const isRecovery = tenant.subscriptionStatus === 'past_due';
  const idempotencyKey = isRecovery
    ? `recover:${tenant.id}:${now.getTime()}`
    : `alta:${tenant.id}:${now.getTime()}`;

  const result = await mpPaymentsProvider.chargeCit({
    tenantId: tenant.id,
    customerId: tenant.mpCustomerId,
    email: contact.email,
    chargeToken: input.chargeToken,
    amount,
    deviceId: input.deviceId,
    identification: input.dni ? { type: 'DNI', number: input.dni } : undefined,
    payerFirstName: contact.firstName,
    payerLastName: contact.lastName,
    idempotencyKey,
    metadataKind: isRecovery ? 'recurring' : 'initial',
  });

  // Recuperación de mora: la máquina de estados recurrente decide (approved →
  // extiende +1 mes y reactiva; rejected → sigue en mora + dunning). Idempotente.
  if (isRecovery) {
    const dueAt = tenant.nextChargeAt ?? now;
    await applyRecurringResult(tenant, result, dueAt, idempotencyKey, log);
    return {
      status:
        result.status === 'approved' ? 'active' : result.status === 'in_process' ? 'pending' : 'rejected',
      recovered: result.status === 'approved',
      threeDsUrl: result.threeDsUrl,
    };
  }

  // Alta: registrar el cobro y aplicar el resultado.
  await recordCharge({
    tenantId: tenant.id,
    mpPaymentId: result.paymentId,
    amount,
    periodStart: now,
    status: result.status,
    statusDetail: result.statusDetail,
    kind: 'initial',
    idempotencyKey,
  });
  if (result.status === 'approved') {
    await applyTenantChargePatch(tenant.id, approvedDecision(now, null).patch);
    log.info({ tenantId: tenant.id, paymentId: result.paymentId }, 'Alta cobrada y activada');
    return { status: 'active', recovered: false };
  }
  if (result.status === 'in_process') {
    log.info({ tenantId: tenant.id, paymentId: result.paymentId }, 'Alta en proceso (async)');
    return { status: 'pending', recovered: false, threeDsUrl: result.threeDsUrl };
  }
  log.warn({ tenantId: tenant.id, statusDetail: result.statusDetail }, 'Alta rechazada');
  return { status: 'rejected', recovered: false };
}

// Cancela la suscripción "a fin de período": deja de cobrar (nextChargeAt=null) y
// conserva el acceso hasta el fin del período ya pagado (nextChargeAt vigente).
// El job subscription-expiry corta el acceso al vencer subscriptionEndsAt. Si no
// hay período pago pendiente, el corte es inmediato.
export async function cancel(
  tenant: Tenant,
  role: string,
  log: FastifyBaseLogger,
): Promise<{ ok: boolean; accessUntil: string | null }> {
  if (role !== 'owner') {
    throw Errors.forbidden('Solo el owner puede cancelar la suscripción', 'INSUFFICIENT_ROLE');
  }
  if (!tenant.mpCustomerId && tenant.subscriptionStatus !== 'active' && tenant.subscriptionStatus !== 'past_due') {
    throw Errors.conflict('No hay una suscripción activa para cancelar', 'NO_SUBSCRIPTION');
  }

  const now = new Date();
  // Solo honramos período pago pendiente si estaba realmente activo.
  const periodEnd =
    tenant.subscriptionStatus === 'active' &&
    tenant.nextChargeAt &&
    tenant.nextChargeAt.getTime() > now.getTime()
      ? tenant.nextChargeAt
      : null;

  if (periodEnd) {
    await applyTenantChargePatch(tenant.id, {
      plan: 'active',
      active: true,
      subscriptionStatus: 'canceled',
      subscriptionEndsAt: periodEnd,
      nextChargeAt: null,
      pastDueAt: null,
    });
    log.info({ tenantId: tenant.id, accessUntil: periodEnd.toISOString() }, 'Suscripción cancelada a fin de período');
    return { ok: true, accessUntil: periodEnd.toISOString() };
  }

  await applyTenantChargePatch(tenant.id, {
    plan: 'canceled',
    active: false,
    subscriptionStatus: 'canceled',
    subscriptionEndsAt: null,
    nextChargeAt: null,
  });
  log.info({ tenantId: tenant.id }, 'Suscripción cancelada (corte inmediato)');
  return { ok: true, accessUntil: null };
}
