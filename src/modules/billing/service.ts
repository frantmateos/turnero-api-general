import { config } from '../../config/index.js';
import { AppError } from '../../lib/errors.js';
import { moduleLogger } from '../../lib/logger.js';
import { invalidateTenantCache } from '../../lib/tenant.js';
import * as mp from './mp.client.js';
import * as repo from './repository.js';

const log = moduleLogger('billing.service');

const PLAN_REASON = 'Kangu — Plan mensual';

export interface SubscribeResult {
  status: mp.PreapprovalStatus;
  initPoint: string | null;
}

export interface BillingStatus {
  subscriptionStatus: mp.PreapprovalStatus | null;
  planAmount: number;
}

// Crea (o recrea) una suscripción pendiente y devuelve el init_point de MP.
// `payerEmail` opcional: si no viene, se usa el email del owner del tenant. MP
// exige que el email del checkout coincida con este payer_email.
export async function subscribe(tenantId: string, payerEmail?: string): Promise<SubscribeResult> {
  const email = payerEmail ?? (await repo.findTenantOwnerEmail(tenantId));
  if (!email) {
    throw new AppError(400, 'PAYER_EMAIL_MISSING', 'No pudimos determinar el email del pagador');
  }

  const preapproval = await mp.createPendingSubscription({
    tenantId,
    payerEmail: email,
    backUrl: `${config.appUrl}/${tenantId}/settings/billing`,
    reason: PLAN_REASON,
  });

  await repo.setSubscription(tenantId, preapproval.id, preapproval.status);
  invalidateTenantCache(tenantId);
  log.info({ tenantId, status: preapproval.status }, 'Suscripción pendiente creada');

  return { status: preapproval.status, initPoint: preapproval.initPoint };
}

export async function cancel(tenantId: string): Promise<void> {
  const tenant = await repo.findTenantById(tenantId);
  if (!tenant?.mpSubscriptionId) {
    throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'No hay una suscripción para cancelar');
  }
  await mp.cancelSubscription(tenant.mpSubscriptionId);
  await repo.setSubscriptionStatus(tenantId, 'cancelled');
  invalidateTenantCache(tenantId);
  log.info({ tenantId }, 'Suscripción cancelada');
}

export async function getStatus(tenantId: string): Promise<BillingStatus> {
  const tenant = await repo.findTenantById(tenantId);
  return {
    subscriptionStatus: (tenant?.subscriptionStatus as mp.PreapprovalStatus | null) ?? null,
    planAmount: config.mpPlanAmountArs,
  };
}
