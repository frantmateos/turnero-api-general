import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import {
  tenants,
  tenantPaymentMethods,
  type Tenant,
  type TenantPaymentMethod,
} from '../../db/global/schema.js';
import { invalidateTenantCache } from '../../lib/tenant.js';

// Datos no sensibles de la tarjeta a persistir para mostrar al cliente.
export interface PaymentMethodData {
  brand: string | null;
  lastFour: string | null;
  expMonth: number | null;
  expYear: number | null;
}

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

// Activa la suscripción del lado de la app cuando MP devuelve la preapproval ya
// autorizada (flujo con card token). Fija el id de MP y deja el tenant activo.
// El webhook reconcilia igualmente ante cualquier cambio posterior.
export async function setSubscriptionActive(
  tenantId: string,
  mpSubscriptionId: string,
): Promise<void> {
  await db
    .update(tenants)
    .set({
      mpSubscriptionId,
      subscriptionStatus: 'active',
      plan: 'active',
      active: true,
      pastDueAt: null,
    })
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

// Guarda (o actualiza) la tarjeta vigente del tenant. Upsert por tenant_id: una
// fila por tenant, siempre la última tarjeta asociada.
export async function upsertPaymentMethod(
  tenantId: string,
  data: PaymentMethodData,
): Promise<void> {
  await db
    .insert(tenantPaymentMethods)
    .values({ tenantId, ...data, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: tenantPaymentMethods.tenantId,
      set: { ...data, updatedAt: new Date() },
    });
}

// Devuelve la tarjeta vigente del tenant (o null si todavía no hay).
export async function findPaymentMethod(
  tenantId: string,
): Promise<TenantPaymentMethod | null> {
  const [pm] = await db
    .select()
    .from(tenantPaymentMethods)
    .where(eq(tenantPaymentMethods.tenantId, tenantId))
    .limit(1);
  return pm ?? null;
}
