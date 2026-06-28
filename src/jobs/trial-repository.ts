import { and, eq, isNull, lt, gte, lte, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { tenants, users, type Tenant } from '../db/global/schema.js';
import { invalidateTenantCache } from '../lib/tenant.js';

// Tenants en trial cuyo período ya venció y siguen activos.
export async function findExpiredTrials(): Promise<Tenant[]> {
  return db
    .select()
    .from(tenants)
    .where(
      and(
        eq(tenants.plan, 'trial'),
        eq(tenants.active, true),
        lt(tenants.trialEndsAt, sql`now()`),
      ),
    );
}

// Tenants en trial que vencen dentro de los próximos 3 días y a los que aún no
// se les envió el aviso (trial_reminder_sent_at IS NULL).
export async function findTrialsExpiringSoon(): Promise<Tenant[]> {
  return db
    .select()
    .from(tenants)
    .where(
      and(
        eq(tenants.plan, 'trial'),
        eq(tenants.active, true),
        isNull(tenants.trialReminderSentAt),
        gte(tenants.trialEndsAt, sql`now()`),
        lte(tenants.trialEndsAt, sql`now() + interval '3 days'`),
      ),
    );
}

// Desactiva un tenant con trial vencido. Invalida el cache para que el
// preHandler de tenant deje de servirlo como activo de inmediato.
export async function deactivateTenant(id: string): Promise<void> {
  await db.update(tenants).set({ active: false, plan: 'expired' }).where(eq(tenants.id, id));
  invalidateTenantCache(id);
}

export async function markReminderSent(id: string): Promise<void> {
  await db.update(tenants).set({ trialReminderSentAt: sql`now()` }).where(eq(tenants.id, id));
}

// El email de contacto vive en el usuario owner, no en el tenant.
export async function findOwnerContact(
  tenantId: string,
): Promise<{ email: string; firstName: string } | null> {
  const [owner] = await db
    .select({ email: users.email, firstName: users.firstName })
    .from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.role, 'owner')))
    .limit(1);
  return owner ?? null;
}
