import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { tenants, users, type Tenant } from '../../db/global/schema.js';
import type { PreapprovalStatus } from './mp.client.js';

// Guarda el preapproval creado (id + estado) en el tenant e invalida su cache.
export async function setSubscription(
  tenantId: string,
  mpSubscriptionId: string,
  status: PreapprovalStatus,
): Promise<void> {
  await db
    .update(tenants)
    .set({ mpSubscriptionId, subscriptionStatus: status })
    .where(eq(tenants.id, tenantId));
}

// Actualiza solo el estado (lo usa el webhook al sincronizar).
export async function setSubscriptionStatus(
  tenantId: string,
  status: PreapprovalStatus,
): Promise<void> {
  await db.update(tenants).set({ subscriptionStatus: status }).where(eq(tenants.id, tenantId));
}

export async function findTenantById(tenantId: string): Promise<Tenant | null> {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return tenant ?? null;
}

// Resuelve el tenant que dispara un evento de webhook por el id del preapproval.
export async function findTenantBySubscriptionId(mpSubscriptionId: string): Promise<Tenant | null> {
  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.mpSubscriptionId, mpSubscriptionId))
    .limit(1);
  return tenant ?? null;
}

// Email del owner del tenant: se usa como payer_email por defecto al suscribir.
export async function findTenantOwnerEmail(tenantId: string): Promise<string | null> {
  const [owner] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.tenantId, tenantId))
    .limit(1);
  return owner?.email ?? null;
}
