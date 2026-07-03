import { and, eq, lt, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { tenants } from '../db/global/schema.js';
import { invalidateTenantCache } from '../lib/tenant.js';
import { moduleLogger } from '../lib/logger.js';

const log = moduleLogger('subscription-expiry');

// Job diario: corta el acceso de los tenants que cancelaron "a fin de período"
// y cuyo período pago ya venció. Mientras subscriptionStatus='canceled' y
// subscription_ends_at es futura, el tenant conserva acceso (active=true); acá
// lo pasamos a canceled/inactivo en un solo UPDATE cuando la fecha ya pasó.
export async function runSubscriptionExpiry(): Promise<void> {
  const rows = await db
    .update(tenants)
    .set({ active: false, plan: 'canceled' })
    .where(
      and(
        eq(tenants.subscriptionStatus, 'canceled'),
        eq(tenants.active, true),
        isNotNull(tenants.subscriptionEndsAt),
        lt(tenants.subscriptionEndsAt, sql`now()`),
      ),
    )
    .returning({ id: tenants.id });

  for (const row of rows) invalidateTenantCache(row.id);
  log.info({ expired: rows.length }, 'Subscription expiry completado');
}
