import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { tenants, users } from '../db/global/schema.js';
import { GRACE_DAYS } from '../modules/billing/constants.js';

// Días de anticipación del "último aviso" respecto al fin de la gracia.
export const FINAL_NOTICE_LEAD_DAYS = 3;

export interface DunningCandidate {
  id: string;
  pastDueAt: Date | null;
  email: string;
  firstName: string;
}

// Tenants en past_due cuyo período de gracia vence dentro de los próximos
// FINAL_NOTICE_LEAD_DAYS días, que aún conservan acceso y a los que todavía no
// les enviamos el último aviso. Trae el owner joineado (un email por tenant).
// Ventana: pastDueAt ∈ [now - GRACE_DAYS, now - (GRACE_DAYS - LEAD)].
export async function findPastDueNearGraceEndWithOwner(): Promise<DunningCandidate[]> {
  const graceInterval = sql.raw(`interval '${GRACE_DAYS} days'`);
  const leadInterval = sql.raw(`interval '${GRACE_DAYS - FINAL_NOTICE_LEAD_DAYS} days'`);
  return db
    .select({
      id: tenants.id,
      pastDueAt: tenants.pastDueAt,
      email: users.email,
      firstName: users.firstName,
    })
    .from(tenants)
    .innerJoin(users, and(eq(users.tenantId, tenants.id), eq(users.role, 'owner')))
    .where(
      and(
        eq(tenants.subscriptionStatus, 'past_due'),
        eq(tenants.active, true),
        isNull(tenants.pastDueFinalNoticeSentAt),
        // Aún no venció la gracia (sigue con acceso).
        sql`${tenants.pastDueAt} > now() - ${graceInterval}`,
        // Ya entró en la ventana de últimos LEAD días.
        sql`${tenants.pastDueAt} <= now() - ${leadInterval}`,
      ),
    )
    .orderBy(tenants.id);
}

// Reclama el envío del último aviso: solo pasa si no se envió antes.
export async function claimFinalNotice(id: string): Promise<boolean> {
  const rows = await db
    .update(tenants)
    .set({ pastDueFinalNoticeSentAt: new Date() })
    .where(and(eq(tenants.id, id), isNull(tenants.pastDueFinalNoticeSentAt)))
    .returning({ id: tenants.id });
  return rows.length > 0;
}

// Revierte el claim si el envío falló (reintenta al día siguiente).
export async function unclaimFinalNotice(id: string): Promise<void> {
  await db.update(tenants).set({ pastDueFinalNoticeSentAt: null }).where(eq(tenants.id, id));
}
