import type { Tenant } from '../../db/global/schema.js';
import { Errors } from '../../lib/errors.js';
import { findOwnerContact } from '../../jobs/trial-repository.js';
import { createSubscription, cancelSubscription } from './mp.client.js';
import { setCanceled, setSubscriptionPending } from './repository.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Planes desde los que un tenant puede (re)iniciar una suscripción.
const SUBSCRIBABLE_PLANS = new Set(['trial', 'expired', 'canceled']);

export async function subscribe(tenant: Tenant): Promise<{ checkoutUrl: string }> {
  if (!SUBSCRIBABLE_PLANS.has(tenant.plan)) {
    throw Errors.conflict('El consultorio ya tiene una suscripción activa', 'ALREADY_SUBSCRIBED');
  }

  const owner = await findOwnerContact(tenant.id);
  if (!owner) {
    throw Errors.notFound('El consultorio no tiene un usuario owner', 'OWNER_NOT_FOUND');
  }

  const { subscriptionId, initPoint } = await createSubscription(tenant.id, owner.email);
  await setSubscriptionPending(tenant.id, subscriptionId);

  return { checkoutUrl: initPoint };
}

export async function cancel(tenant: Tenant, role: string): Promise<{ ok: boolean }> {
  if (role !== 'owner') {
    throw Errors.forbidden('Solo el owner puede cancelar la suscripción', 'INSUFFICIENT_ROLE');
  }
  if (!tenant.mpSubscriptionId) {
    throw Errors.conflict('No hay una suscripción activa para cancelar', 'NO_SUBSCRIPTION');
  }

  await cancelSubscription(tenant.mpSubscriptionId);
  await setCanceled(tenant.id);

  return { ok: true };
}

export function getStatus(tenant: Tenant): {
  plan: string;
  subscriptionStatus: string | null;
  trialEndsAt: Date | null;
  daysLeft: number;
} {
  const daysLeft = tenant.trialEndsAt
    ? Math.max(0, Math.ceil((tenant.trialEndsAt.getTime() - Date.now()) / MS_PER_DAY))
    : 0;

  return {
    plan: tenant.plan,
    subscriptionStatus: tenant.subscriptionStatus,
    trialEndsAt: tenant.trialEndsAt,
    daysLeft,
  };
}
