import type { FastifyBaseLogger } from 'fastify';
import type { Tenant } from '../../db/global/schema.js';
import { AppError, Errors } from '../../lib/errors.js';
import { findOwnerContact } from '../../jobs/trial-repository.js';
import {
  createSubscription,
  updateSubscriptionCard,
  cancelSubscription,
  type MpPreapprovalStatus,
} from './mp.client.js';
import {
  setCanceled,
  setSubscriptionPending,
  setSubscriptionActive,
  findPaymentMethod,
} from './repository.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Planes desde los que un tenant puede iniciar una suscripción nueva.
const SUBSCRIBABLE_PLANS = new Set(['trial', 'expired', 'canceled']);
// Planes con una suscripción existente que el tenant reactiva actualizando la
// tarjeta de la preapproval (PUT), ahora posible porque capturamos el card token.
const REACTIVATABLE_PLANS = new Set(['past_due', 'paused']);

// Mensaje accionable para el usuario cuando MP rechaza la tarjeta (el detalle
// real —high_risk, fondos, datos— queda logueado en mp.client, no se expone).
const CARD_REJECTED_MSG =
  'No pudimos validar tu tarjeta. Probá con otra tarjeta o verificá los datos ingresados.';

// Valida que el email tenga formato usable por MP: un `@` y un punto posterior.
function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Ejecuta una llamada a MP que procesa el card token y traduce un fallo de la API
// (MP_API_ERROR) a un rechazo de tarjeta accionable. Los errores de negocio
// propios y el de "MP no configurado" se propagan sin tocar. El card token es de
// un solo uso: no reintentamos con el mismo token.
async function withCardErrorHandling<T>(
  tenantId: string,
  reactivation: boolean,
  log: FastifyBaseLogger,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AppError && err.code === 'MP_API_ERROR') {
      log.warn({ err, tenantId, reactivation }, 'MP rechazó el procesamiento de la tarjeta');
      throw new AppError(402, 'CARD_REJECTED', CARD_REJECTED_MSG);
    }
    throw err;
  }
}

// Persiste el estado del tenant según el estado real que devolvió MP para la
// preapproval y devuelve el estado a nivel app. `authorized` activa el tenant;
// `pending` (cargo de verificación aún procesándose) deja que el webhook confirme.
// Cualquier otro estado significa que la tarjeta no quedó vinculada.
async function persistFromStatus(
  tenantId: string,
  subscriptionId: string,
  status: MpPreapprovalStatus,
  log: FastifyBaseLogger,
): Promise<'active' | 'pending'> {
  if (status === 'authorized') {
    await setSubscriptionActive(tenantId, subscriptionId);
    return 'active';
  }
  if (status === 'pending') {
    await setSubscriptionPending(tenantId, subscriptionId);
    return 'pending';
  }
  log.error({ tenantId, subscriptionId, status }, 'La suscripción no quedó autorizada');
  throw new AppError(402, 'CARD_REJECTED', CARD_REJECTED_MSG);
}

// Inicia o reactiva la suscripción con un card token generado in-page (Brick).
// El pagador NO inicia sesión en MP. Cubre dos casos con el mismo endpoint:
//  - Alta nueva (trial/expired/canceled): crea una preapproval `authorized`.
//  - Reactivación (past_due/paused): actualiza la tarjeta de la preapproval
//    existente (PUT), sin crear una nueva.
export async function subscribe(
  tenant: Tenant,
  cardToken: string,
  log: FastifyBaseLogger,
): Promise<{ status: 'active' | 'pending' }> {
  const isNew = SUBSCRIBABLE_PLANS.has(tenant.plan);
  const isReactivation = REACTIVATABLE_PLANS.has(tenant.plan) && !!tenant.mpSubscriptionId;
  if (!isNew && !isReactivation) {
    throw Errors.conflict('El consultorio ya tiene una suscripción activa', 'ALREADY_SUBSCRIBED');
  }

  if (isReactivation) {
    const subscriptionId = tenant.mpSubscriptionId!;
    const updated = await withCardErrorHandling(tenant.id, true, log, () =>
      updateSubscriptionCard(subscriptionId, cardToken),
    );
    const status = await persistFromStatus(tenant.id, subscriptionId, updated.status, log);
    log.info({ tenantId: tenant.id, subscriptionId, status }, 'Suscripción reactivada (card token)');
    return { status };
  }

  const owner = await findOwnerContact(tenant.id);
  if (!owner) {
    throw Errors.notFound('El consultorio no tiene un usuario owner', 'OWNER_NOT_FOUND');
  }
  if (!isValidEmail(owner.email)) {
    throw Errors.badRequest(
      'El email del titular no es válido para procesar el pago',
      'INVALID_OWNER_EMAIL',
    );
  }

  const { subscriptionId, status: mpStatus } = await withCardErrorHandling(
    tenant.id,
    false,
    log,
    () => createSubscription(tenant.id, owner.email, cardToken),
  );
  const status = await persistFromStatus(tenant.id, subscriptionId, mpStatus, log);
  log.info({ tenantId: tenant.id, subscriptionId, status }, 'Suscripción iniciada (card token)');
  return { status };
}

export async function cancel(
  tenant: Tenant,
  role: string,
  log: FastifyBaseLogger,
): Promise<{ ok: boolean }> {
  if (role !== 'owner') {
    throw Errors.forbidden('Solo el owner puede cancelar la suscripción', 'INSUFFICIENT_ROLE');
  }
  if (!tenant.mpSubscriptionId) {
    throw Errors.conflict('No hay una suscripción activa para cancelar', 'NO_SUBSCRIPTION');
  }

  await cancelSubscription(tenant.mpSubscriptionId);
  await setCanceled(tenant.id);
  log.info({ tenantId: tenant.id }, 'Suscripción cancelada');

  return { ok: true };
}

const GRACE_DAYS = 7;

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
    paymentMethod: pm
      ? { brand: pm.brand, lastFour: pm.lastFour, expMonth: pm.expMonth, expYear: pm.expYear }
      : null,
  };
}
