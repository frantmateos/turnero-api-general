import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../../db/index.js';
import {
  tenants,
  tenantPaymentMethods,
  users,
  type Tenant,
  type TenantPaymentMethod,
} from '../../db/global/schema.js';
import { invalidateTenantCache } from '../../lib/tenant.js';

// Email del usuario autenticado, usado como payer_email de la preapproval. El
// JWT no lo incluye, así que lo leemos de la fila del usuario.
export async function findUserEmail(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.email ?? null;
}

// Contacto del owner del tenant, para avisos de billing (dunning). El webhook no
// tiene un usuario en contexto, así que resuelve el owner por tenant.
export async function findTenantOwnerContact(
  tenantId: string,
): Promise<{ email: string; firstName: string } | null> {
  const [row] = await db
    .select({ email: users.email, firstName: users.firstName })
    .from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.role, 'owner')))
    .limit(1);
  return row ?? null;
}

// Reclama el envío del email inmediato de pago rechazado: solo pasa si
// past_due_reminder_sent_at está en null. Evita reenviarlo en cada reintento de
// MP. Devuelve false si ya se había reclamado.
export async function claimPastDueReminder(tenantId: string): Promise<boolean> {
  const rows = await db
    .update(tenants)
    .set({ pastDueReminderSentAt: new Date() })
    .where(and(eq(tenants.id, tenantId), isNull(tenants.pastDueReminderSentAt)))
    .returning({ id: tenants.id });
  return rows.length > 0;
}

// Revierte el claim del email inmediato si el envío falló (reintenta luego).
export async function unclaimPastDueReminder(tenantId: string): Promise<void> {
  await db.update(tenants).set({ pastDueReminderSentAt: null }).where(eq(tenants.id, tenantId));
}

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
    // Limpiamos subscriptionEndsAt: si venía de una cancelación a fin de período,
    // reactivar deja sin efecto ese vencimiento programado.
    .set({ mpSubscriptionId, subscriptionStatus: 'pending', subscriptionEndsAt: null })
    .where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

// Activa la suscripción de inmediato: MP autorizó la preapproval en la propia
// respuesta del alta (card token válido). Deja el estado igual que la
// confirmación del webhook (que llegará luego y es idempotente): acceso pleno
// y limpieza de morosidad/cancelación programada previas.
export async function setSubscriptionActive(
  tenantId: string,
  mpSubscriptionId: string,
): Promise<void> {
  await db
    .update(tenants)
    .set({
      mpSubscriptionId,
      plan: 'active',
      active: true,
      subscriptionStatus: 'active',
      pastDueAt: null,
      subscriptionEndsAt: null,
      pastDueReminderSentAt: null,
      pastDueFinalNoticeSentAt: null,
    })
    .where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

// Cancela la suscripción del lado de la app y desactiva el tenant de inmediato.
// Se usa cuando no hay período pago pendiente (p. ej. cancelar durante past_due).
export async function setCanceled(tenantId: string): Promise<void> {
  await db
    .update(tenants)
    .set({ subscriptionStatus: 'canceled', plan: 'canceled', active: false, subscriptionEndsAt: null })
    .where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

// Cancela "a fin de período": marca la suscripción como canceled pero CONSERVA
// el acceso (plan 'active' + active) hasta `endsAt` (= next_payment_date del
// período ya pagado). Fija plan/active explícitamente para que el estado quede
// coherente (con acceso) aunque el tenant viniera de un estado inconsistente.
// El job de expiración lo desactiva al vencer esa fecha.
export async function setCanceledAtPeriodEnd(tenantId: string, endsAt: Date): Promise<void> {
  await db
    .update(tenants)
    .set({
      plan: 'active',
      active: true,
      subscriptionStatus: 'canceled',
      subscriptionEndsAt: endsAt,
      pastDueAt: null,
    })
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
// fila por tenant, siempre la última tarjeta asociada. El claim del aviso de
// vencimiento se resetea SOLO si cambió el vencimiento (tarjeta nueva): los
// cobros mensuales exitosos con la misma tarjeta no deben re-disparar el aviso.
export async function upsertPaymentMethod(
  tenantId: string,
  data: PaymentMethodData,
): Promise<void> {
  await db
    .insert(tenantPaymentMethods)
    .values({ tenantId, ...data, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: tenantPaymentMethods.tenantId,
      set: {
        ...data,
        updatedAt: new Date(),
        expiryNotifiedAt: sql`CASE
          WHEN ${tenantPaymentMethods.expMonth} IS DISTINCT FROM excluded.exp_month
            OR ${tenantPaymentMethods.expYear} IS DISTINCT FROM excluded.exp_year
          THEN NULL
          ELSE ${tenantPaymentMethods.expiryNotifiedAt}
        END`,
      },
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
