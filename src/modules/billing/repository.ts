import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { tenants, type Tenant } from '../../db/global/schema.js';
import { invalidateTenantCache } from '../../lib/tenant.js';

// Marca el inicio de una suscripción: guarda el id de MP y deja el estado en
// pending hasta que el webhook confirme el pago (authorized).
export async function setSubscriptionPending(
  tenantId: string,
  mpSubscriptionId: string,
): Promise<void> {
  await db
    .update(tenants)
    .set({ mpSubscriptionId, subscriptionStatus: 'pending' })
    .where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

// Cancela la suscripción del lado de la app: desactiva el tenant.
export async function setCanceled(tenantId: string): Promise<void> {
  await db
    .update(tenants)
    .set({ subscriptionStatus: 'canceled', plan: 'canceled', active: false })
    .where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

// Busca el tenant asociado a una suscripción de MP (usado por el webhook).
export async function findTenantByMpSubscriptionId(
  mpSubscriptionId: string,
): Promise<Tenant | null> {
  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.mpSubscriptionId, mpSubscriptionId))
    .limit(1);
  return tenant ?? null;
}
