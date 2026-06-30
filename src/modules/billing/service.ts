import type { FastifyBaseLogger } from 'fastify';
import type { Tenant } from '../../db/global/schema.js';
import { Errors } from '../../lib/errors.js';
import { findOwnerContact } from '../../jobs/trial-repository.js';
import {
  createSubscription,
  cancelSubscription,
  getSubscription,
} from './mp.client.js';
import {
  setCanceled,
  setSubscriptionPending,
  findPaymentMethod,
} from './repository.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Planes desde los que un tenant puede iniciar una suscripción nueva.
const SUBSCRIBABLE_PLANS = new Set(['trial', 'expired', 'canceled']);
// Planes con una suscripción existente que el tenant reactiva creando una nueva
// preapproval (no se puede cambiar la tarjeta de una preapproval por redirect).
const REACTIVATABLE_PLANS = new Set(['past_due', 'paused']);

// Valida que el email tenga formato usable por MP: un `@` y un punto posterior.
function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Inicia o reactiva la suscripción y devuelve el checkout de MP al que redirigir.
// Cubre tres casos con el mismo endpoint:
//  - Alta nueva (trial/expired/canceled): crea una preapproval pending.
//  - Reactivación (past_due/paused): crea una preapproval NUEVA y cancela la
//    vieja (MP no permite cambiar la tarjeta de una preapproval vía redirect).
// La tarjeta usada se persiste recién tras el primer cobro (la resuelve el webhook).
export async function subscribe(
  tenant: Tenant,
  log: FastifyBaseLogger,
): Promise<{ checkoutUrl: string }> {
  const isNew = SUBSCRIBABLE_PLANS.has(tenant.plan);
  const isReactivation = REACTIVATABLE_PLANS.has(tenant.plan) && !!tenant.mpSubscriptionId;
  if (!isNew && !isReactivation) {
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

  const oldSubId = isReactivation ? tenant.mpSubscriptionId : null;
  const { subscriptionId, initPoint } = await createSubscription(tenant.id, owner.email);

  // Apuntamos el tenant a la NUEVA suscripción ANTES de cancelar la vieja: así,
  // cuando la cancelación dispare un webhook `cancelled` de la vieja,
  // findTenantByMpSubscriptionId(oldId) no encuentra tenant y el evento se ignora
  // (en vez de degradar al tenant a 'canceled' en plena reactivación).
  await setSubscriptionPending(tenant.id, subscriptionId);

  if (oldSubId && oldSubId !== subscriptionId) {
    await cancelSubscription(oldSubId).catch((err) =>
      log.warn({ err, tenantId: tenant.id }, 'No se pudo cancelar la preapproval anterior'),
    );
  }

  log.info(
    { tenantId: tenant.id, subscriptionId, reactivation: isReactivation },
    'Suscripción iniciada (redirect)',
  );

  return { checkoutUrl: initPoint };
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
