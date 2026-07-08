import { and, eq, isNull, isNotNull, lte, or } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import { db } from '../../db/index.js';
import {
  tenants,
  tenantPaymentMethods,
  billingCharges,
  users,
  type Tenant,
  type TenantPaymentMethod,
} from '../../db/global/schema.js';
import { invalidateTenantCache } from '../../lib/tenant.js';
import type { TenantChargePatch } from './state-machine.js';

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

// Contacto del usuario autenticado (email + nombre) para el payer/additional_info.
export async function findUserContact(
  userId: string,
): Promise<{ email: string; firstName: string; lastName: string } | null> {
  const [row] = await db
    .select({ email: users.email, firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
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

// Alta nueva: guarda el id de la preapproval pending como suscripción del tenant
// y deja el estado en pending hasta que el webhook confirme la autorización. La
// pending vive directo en mp_subscription_id (no hay suscripción vigente que
// reemplazar). Guarda el email usado para poder comparar en reintentos.
export async function setSubscriptionPending(
  tenantId: string,
  mpSubscriptionId: string,
  payerEmail: string,
): Promise<void> {
  await db
    .update(tenants)
    // Limpiamos subscriptionEndsAt: si venía de una cancelación a fin de período,
    // reactivar deja sin efecto ese vencimiento programado. Limpiamos también
    // cualquier pending de reemplazo previa (esta alta la reemplaza).
    .set({
      mpSubscriptionId,
      subscriptionStatus: 'pending',
      subscriptionEndsAt: null,
      mpPendingSubscriptionId: null,
      mpPendingPayerEmail: payerEmail,
      mpPendingCreatedAt: new Date(),
    })
    .where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

// Reemplazo (cambio de tarjeta / reactivación): guarda la nueva preapproval
// pending "en vuelo" SIN tocar la suscripción vigente. Cuando MP la autorice, el
// webhook la promociona a mp_subscription_id y cancela la anterior.
export async function setPendingReplacement(
  tenantId: string,
  pendingSubscriptionId: string,
  payerEmail: string,
): Promise<void> {
  await db
    .update(tenants)
    .set({
      mpPendingSubscriptionId: pendingSubscriptionId,
      mpPendingPayerEmail: payerEmail,
      mpPendingCreatedAt: new Date(),
    })
    .where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

// Limpia la pending de reemplazo en vuelo (p. ej. cuando se cancela o se
// abandona sin autorizar). No toca la suscripción vigente.
export async function clearPendingReplacement(tenantId: string): Promise<void> {
  await db
    .update(tenants)
    .set({ mpPendingSubscriptionId: null, mpPendingPayerEmail: null, mpPendingCreatedAt: null })
    .where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

// Activa (o promociona) una suscripción: fija `mpSubscriptionId` como la
// suscripción vigente del tenant y limpia toda morosidad / cancelación
// programada / pending en vuelo. Es la primitiva de "promoción" de una pending
// autorizada: al pasarle el id de la pending, esta queda como la suscripción
// vigente y se limpian mp_pending_*. Idempotente (fija valores absolutos), así
// que webhook y service pueden llamarla sin coordinarse.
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
      mpPendingSubscriptionId: null,
      mpPendingPayerEmail: null,
      mpPendingCreatedAt: null,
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

// Descarta una pending de ALTA NUEVA abandonada (nunca autorizada): borra el id
// pending de mp_subscription_id y vuelve subscriptionStatus a null, dejando al
// tenant como estaba antes de intentar suscribirse (plan sin cambios) para que
// pueda reintentar. Guard por subscription_status='pending' para no tocar una
// suscripción ya activa por una carrera. Lo usa el cron de conciliación.
export async function resetAbandonedNewPending(tenantId: string): Promise<void> {
  await db
    .update(tenants)
    .set({
      mpSubscriptionId: null,
      subscriptionStatus: null,
      mpPendingSubscriptionId: null,
      mpPendingPayerEmail: null,
      mpPendingCreatedAt: null,
    })
    .where(and(eq(tenants.id, tenantId), eq(tenants.subscriptionStatus, 'pending')));
  invalidateTenantCache(tenantId);
}

// Busca el tenant asociado a una suscripción de MP (usado por el webhook).
// Matchea tanto la suscripción vigente (mp_subscription_id) como una pending en
// vuelo (mp_pending_subscription_id): el evento `authorized` de una pending llega
// con su propio id, y el caller decide si promocionarla comparando contra
// tenant.mpPendingSubscriptionId.
export async function findTenantByMpSubscriptionId(
  mpSubscriptionId: string,
): Promise<Tenant | null> {
  const [tenant] = await db
    .select()
    .from(tenants)
    .where(
      or(
        eq(tenants.mpSubscriptionId, mpSubscriptionId),
        eq(tenants.mpPendingSubscriptionId, mpSubscriptionId),
      ),
    )
    .limit(1);
  return tenant ?? null;
}

// Adjunta el id de suscripción de MP a un tenant que todavía no tenía ninguno.
// Fallback del webhook cuando la suscripción se creó en MP pero la escritura
// local se perdió: al llegar el evento lo resolvemos por external_reference y
// recuperamos el id. El guard `mp_subscription_id IS NULL` evita pisar una
// suscripción vigente en un doble-match raro.
export async function attachSubscriptionId(
  tenantId: string,
  mpSubscriptionId: string,
): Promise<void> {
  await db
    .update(tenants)
    .set({ mpSubscriptionId })
    .where(and(eq(tenants.id, tenantId), isNull(tenants.mpSubscriptionId)));
  invalidateTenantCache(tenantId);
}

// ─── Modelo "cobro propio" (Payments API) ────────────────────────────────────

// Guarda las referencias de la tarjeta guardada en MP (nunca el PAN).
export async function setCardRefs(
  tenantId: string,
  mpCustomerId: string,
  mpCardId: string,
): Promise<void> {
  await db
    .update(tenants)
    .set({ mpCustomerId, mpCardId })
    .where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

// Aplica un patch de la máquina de estados al tenant (idempotente: valores
// absolutos). Patch vacío = no-op (p. ej. rechazo del primer cobro / duplicado).
export async function applyTenantChargePatch(
  tenantId: string,
  patch: TenantChargePatch,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  await db.update(tenants).set(patch).where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

// Registra un intento de cobro. El unique de idempotency_key evita duplicar el
// cobro ante reintentos del cron/webhook: devuelve false si ya existía.
export async function recordCharge(input: {
  tenantId: string;
  mpPaymentId: string | null;
  amount: number;
  periodStart: Date | null;
  status: string;
  statusDetail: string | null;
  kind: string;
  idempotencyKey: string;
}): Promise<boolean> {
  const rows = await db
    .insert(billingCharges)
    .values(input)
    .onConflictDoNothing({ target: billingCharges.idempotencyKey })
    .returning({ id: billingCharges.id });
  return rows.length > 0;
}

// Estado actual de un cobro por su payment id (para que el webhook no re-aplique
// la máquina de estados sobre un cobro ya resuelto sincrónicamente).
export async function findChargeStatusByPaymentId(mpPaymentId: string): Promise<string | null> {
  const [row] = await db
    .select({ status: billingCharges.status })
    .from(billingCharges)
    .where(eq(billingCharges.mpPaymentId, mpPaymentId))
    .limit(1);
  return row?.status ?? null;
}

// Actualiza el estado de un cobro por su payment id (confirmación asíncrona del
// webhook: in_process → approved/rejected).
export async function updateChargeByPaymentId(
  mpPaymentId: string,
  status: string,
  statusDetail: string | null,
): Promise<void> {
  await db
    .update(billingCharges)
    .set({ status, statusDetail })
    .where(eq(billingCharges.mpPaymentId, mpPaymentId));
}

// Tenants a cobrar hoy: con próximo cobro vencido, tarjeta guardada, y con acceso
// vigente (active=true) — durante la gracia se reintenta; una vez que
// past-due-enforcement corta el acceso (active=false), DEJAMOS de cobrar: la
// recuperación pasa a ser manual (el tenant cambia la tarjeta → cobro inmediato),
// para no debitar indefinidamente una cuenta ya bloqueada.
export async function findDueForCharge(now: Date, limit = 500): Promise<Tenant[]> {
  return db
    .select()
    .from(tenants)
    .where(
      and(
        eq(tenants.active, true),
        isNotNull(tenants.nextChargeAt),
        lte(tenants.nextChargeAt, now),
        isNotNull(tenants.mpCustomerId),
        isNotNull(tenants.mpCardId),
        or(eq(tenants.subscriptionStatus, 'active'), eq(tenants.subscriptionStatus, 'past_due')),
      ),
    )
    .limit(limit);
}

// Busca el tenant por su id. Se usa como fallback de matching del webhook por
// `external_reference` (que es el tenantId) cuando todavía no teníamos guardado
// el id de la suscripción. Lectura directa (sin la cache de lib/tenant) para
// trabajar sobre el estado fresco durante el procesamiento del webhook.
export async function findTenantById(tenantId: string): Promise<Tenant | null> {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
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
