import type { FastifyBaseLogger } from 'fastify';
import type { Tenant } from '../../db/global/schema.js';
import { Errors } from '../../lib/errors.js';
import { findOwnerContact } from '../../jobs/trial-repository.js';
import {
  createSubscription,
  createSubscriptionAuthorized,
  updateSubscriptionCard,
  cancelSubscription,
  getSubscription,
  getCardToken,
  type MpCardToken,
} from './mp.client.js';
import {
  setCanceled,
  setSubscriptionPending,
  setPaymentMethodUpdating,
  upsertPaymentMethod,
  findPaymentMethod,
} from './repository.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Planes desde los que un tenant puede (re)iniciar una suscripción.
const SUBSCRIBABLE_PLANS = new Set(['trial', 'expired', 'canceled']);

// Valida que el email tenga formato usable por MP: un `@` y un punto posterior.
function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Persiste los datos no sensibles de la tarjeta para mostrarle al cliente qué
// tarjeta quedó cobrando. Best-effort: nunca interrumpe el alta/actualización de
// la suscripción (mostrar la tarjeta es secundario frente a cobrar).
async function persistPaymentMethod(
  tenantId: string,
  card: MpCardToken | null,
  log: FastifyBaseLogger,
): Promise<void> {
  if (!card) return;
  try {
    await upsertPaymentMethod(tenantId, {
      brand: card.bin_attributes?.brand?.code ?? null,
      lastFour: card.last_four_digits ?? null,
      expMonth: card.expiration_month ?? null,
      expYear: card.expiration_year ?? null,
    });
  } catch (err) {
    log.warn({ err, tenantId }, 'No se pudo guardar la tarjeta del tenant');
  }
}

export async function subscribe(
  tenant: Tenant,
  log: FastifyBaseLogger,
): Promise<{ checkoutUrl: string }> {
  if (!SUBSCRIBABLE_PLANS.has(tenant.plan)) {
    throw Errors.conflict('El consultorio ya tiene una suscripción activa', 'ALREADY_SUBSCRIBED');
  }

  // Evita preapprovals huérfanas ante doble click / reload / reintento: si ya hay
  // una suscripción pending, reusamos su checkout si sigue pending en MP. Si la
  // consulta falla (p. ej. la preapproval fue eliminada y MP devuelve 404),
  // seguimos con la creación normal en lugar de bloquear al usuario.
  if (tenant.subscriptionStatus === 'pending' && tenant.mpSubscriptionId) {
    try {
      const existing = await getSubscription(tenant.mpSubscriptionId);
      if (existing.status === 'pending' && existing.init_point) {
        return { checkoutUrl: existing.init_point };
      }
    } catch (err) {
      log.warn(
        { err, tenantId: tenant.id },
        'No se pudo consultar la suscripción pending; se creará una nueva',
      );
    }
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

  const { subscriptionId, initPoint } = await createSubscription(tenant.id, owner.email);
  await setSubscriptionPending(tenant.id, subscriptionId);
  log.info({ tenantId: tenant.id, subscriptionId }, 'Suscripción iniciada (redirect)');

  return { checkoutUrl: initPoint };
}

// Crea una suscripción autorizada usando un card_token_id generado en el
// frontend. No requiere redirección: el webhook confirma el estado final.
export async function subscribeAuthorized(
  tenant: Tenant,
  cardTokenId: string,
  log: FastifyBaseLogger,
  payerEmailInput?: string,
): Promise<{ ok: boolean }> {
  if (!SUBSCRIBABLE_PLANS.has(tenant.plan)) {
    throw Errors.conflict('El consultorio ya tiene una suscripción activa', 'ALREADY_SUBSCRIBED');
  }

  // Si ya hay una pending en DB, no creamos otra: dejamos que el webhook la resuelva.
  if (tenant.subscriptionStatus === 'pending' && tenant.mpSubscriptionId) {
    return { ok: true };
  }

  const owner = await findOwnerContact(tenant.id);
  if (!owner) {
    throw Errors.notFound('El consultorio no tiene un usuario owner', 'OWNER_NOT_FOUND');
  }

  // El email para los comprobantes lo elige quien paga (campo del formulario).
  // Si viene vacío, usamos el del owner. A ese email MP envía las notificaciones
  // de cobro de la suscripción.
  const payerEmail = (payerEmailInput ?? '').trim() || owner.email;
  if (!isValidEmail(payerEmail)) {
    throw Errors.badRequest(
      'El email para los comprobantes no es válido',
      'INVALID_PAYER_EMAIL',
    );
  }

  // Leemos los datos de la tarjeta antes de crear la suscripción (el token sigue
  // siendo válido) y los persistimos recién si la creación tuvo éxito.
  const card = await getCardToken(cardTokenId).catch((err) => {
    log.warn({ err, tenantId: tenant.id }, 'No se pudo leer el card token');
    return null;
  });

  const { subscriptionId } = await createSubscriptionAuthorized(
    tenant.id,
    payerEmail,
    cardTokenId,
  );
  await setSubscriptionPending(tenant.id, subscriptionId);
  await persistPaymentMethod(tenant.id, card, log);
  log.info({ tenantId: tenant.id, subscriptionId }, 'Suscripción autorizada creada');

  return { ok: true };
}

// Actualiza la tarjeta de pago en una suscripción existente que está en past_due
// o paused. No crea una nueva preapproval: actualiza la existente con el nuevo
// card_token y la reactiva. El webhook confirma el estado final.
export async function updatePaymentMethod(
  tenant: Tenant,
  cardTokenId: string,
  log: FastifyBaseLogger,
): Promise<{ ok: boolean }> {
  const needsUpdate = tenant.subscriptionStatus === 'past_due' || tenant.plan === 'paused';
  if (!needsUpdate) {
    throw Errors.conflict(
      'Solo se puede actualizar la tarjeta en suscripciones con mora o pausadas',
      'INVALID_STATE_FOR_UPDATE',
    );
  }
  if (!tenant.mpSubscriptionId) {
    throw Errors.conflict('No hay una suscripción activa para actualizar', 'NO_SUBSCRIPTION');
  }

  const card = await getCardToken(cardTokenId).catch((err) => {
    log.warn({ err, tenantId: tenant.id }, 'No se pudo leer el card token');
    return null;
  });

  await updateSubscriptionCard(tenant.mpSubscriptionId, cardTokenId);
  await setPaymentMethodUpdating(tenant.id);
  await persistPaymentMethod(tenant.id, card, log);
  log.info({ tenantId: tenant.id }, 'Método de pago actualizado');

  return { ok: true };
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
