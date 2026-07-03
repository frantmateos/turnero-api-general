import { and, eq, isNull, gte, lte, lt, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { tenants, users } from '../db/global/schema.js';
import { invalidateTenantCache } from '../lib/tenant.js';

// Desactiva en un solo UPDATE todos los tenants en trial vencido y devuelve sus
// ids. Atómico: no hay ventana entre el SELECT y el UPDATE por tenant.
export async function deactivateExpiredTrials(): Promise<string[]> {
  const rows = await db
    .update(tenants)
    .set({ active: false, plan: 'expired' })
    .where(
      and(
        eq(tenants.plan, 'trial'),
        eq(tenants.active, true),
        lt(tenants.trialEndsAt, sql`now()`),
      ),
    )
    .returning({ id: tenants.id });
  for (const row of rows) invalidateTenantCache(row.id);
  return rows.map((row) => row.id);
}

export interface TrialReminderCandidate {
  id: string;
  trialEndsAt: Date | null;
  email: string;
  firstName: string;
}

// Tenants en trial que vencen dentro de los próximos 3 días, sin aviso enviado,
// con el contacto del owner ya joineado (evita una query por tenant).
export async function findTrialsExpiringSoonWithOwner(): Promise<TrialReminderCandidate[]> {
  return db
    .selectDistinctOn([tenants.id], {
      id: tenants.id,
      trialEndsAt: tenants.trialEndsAt,
      email: users.email,
      firstName: users.firstName,
    })
    .from(tenants)
    .innerJoin(users, and(eq(users.tenantId, tenants.id), eq(users.role, 'owner')))
    .where(
      and(
        eq(tenants.plan, 'trial'),
        eq(tenants.active, true),
        isNull(tenants.trialReminderSentAt),
        gte(tenants.trialEndsAt, sql`now()`),
        lte(tenants.trialEndsAt, sql`now() + interval '3 days'`),
      ),
    )
    .orderBy(tenants.id);
}

// Reclama el derecho a enviar el aviso: solo un caller puede pasar el
// WHERE trial_reminder_sent_at IS NULL. Devuelve false si otro ya lo reclamó.
export async function claimReminder(id: string): Promise<boolean> {
  const rows = await db
    .update(tenants)
    .set({ trialReminderSentAt: sql`now()` })
    .where(and(eq(tenants.id, id), isNull(tenants.trialReminderSentAt)))
    .returning({ id: tenants.id });
  return rows.length > 0;
}

// Revierte el claim cuando el email falló, para reintentar al día siguiente.
export async function unclaimReminder(id: string): Promise<void> {
  await db.update(tenants).set({ trialReminderSentAt: null }).where(eq(tenants.id, id));
}
