import { and, eq, isNull, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { tenants, tenantPaymentMethods, users } from '../db/global/schema.js';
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

export interface CardExpiryCandidate {
  id: string; // tenant id
  brand: string | null;
  lastFour: string | null;
  expMonth: number;
  expYear: number;
  email: string;
  firstName: string;
}

// Tenants activos con suscripción vigente cuya tarjeta vence este mes o el que
// viene (o ya venció) y a los que todavía no les avisamos. La comparación
// (year*12 + month) <= (hoy + 1 mes) captura vencimientos inminentes y tarjetas
// ya vencidas cuyo débito aún no falló.
export async function findActiveWithCardExpiringWithOwner(): Promise<CardExpiryCandidate[]> {
  return db
    .select({
      id: tenants.id,
      brand: tenantPaymentMethods.brand,
      lastFour: tenantPaymentMethods.lastFour,
      expMonth: sql<number>`${tenantPaymentMethods.expMonth}`,
      expYear: sql<number>`${tenantPaymentMethods.expYear}`,
      email: users.email,
      firstName: users.firstName,
    })
    .from(tenantPaymentMethods)
    .innerJoin(tenants, eq(tenants.id, tenantPaymentMethods.tenantId))
    .innerJoin(users, and(eq(users.tenantId, tenants.id), eq(users.role, 'owner')))
    .where(
      and(
        eq(tenants.active, true),
        eq(tenants.subscriptionStatus, 'active'),
        isNull(tenantPaymentMethods.expiryNotifiedAt),
        isNotNull(tenantPaymentMethods.expMonth),
        isNotNull(tenantPaymentMethods.expYear),
        sql`(${tenantPaymentMethods.expYear} * 12 + ${tenantPaymentMethods.expMonth})
          <= (extract(year from now())::int * 12 + extract(month from now())::int + 1)`,
      ),
    )
    .orderBy(tenants.id);
}

// Reclama el envío del aviso de vencimiento: solo pasa si no se envió antes
// para esta tarjeta (el upsert lo resetea cuando cambia el vencimiento).
export async function claimExpiryNotice(tenantId: string): Promise<boolean> {
  const rows = await db
    .update(tenantPaymentMethods)
    .set({ expiryNotifiedAt: new Date() })
    .where(
      and(
        eq(tenantPaymentMethods.tenantId, tenantId),
        isNull(tenantPaymentMethods.expiryNotifiedAt),
      ),
    )
    .returning({ id: tenantPaymentMethods.id });
  return rows.length > 0;
}

// Revierte el claim si el envío falló (reintenta al día siguiente).
export async function unclaimExpiryNotice(tenantId: string): Promise<void> {
  await db
    .update(tenantPaymentMethods)
    .set({ expiryNotifiedAt: null })
    .where(eq(tenantPaymentMethods.tenantId, tenantId));
}
