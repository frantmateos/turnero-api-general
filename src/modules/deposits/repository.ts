import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import {
  appointments,
  appointmentDeposits,
  appointmentPayments,
  clients,
  settings,
  treatments,
  type AppointmentDeposit,
} from '../../db/tenant/schema.js';

const DEPOSIT_SETTING_KEYS = [
  'deposit_enabled',
  'deposit_mode',
  'deposit_amount',
  'deposit_percent',
  'deposit_expiry_minutes',
  'deposit_cancellation_hours',
  'deposit_policy_text',
  'clinic_name',
] as const;

// Lee las settings de seña (KV por tenant) como un mapa crudo. La coerción a
// tipos vive en el service (computeDeposit / policy).
export async function readDepositSettings(db: TenantDb): Promise<Record<string, string>> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, [...DEPOSIT_SETTING_KEYS]));
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export interface AppointmentForDeposit {
  id: string;
  price: string | null;
  clientId: string | null;
  depositStatus: string;
  treatmentDepositMode: string | null;
  treatmentDepositValue: string | null;
  treatmentName: string;
  clientEmail: string | null;
  clientPhone: string | null;
  clientFirstName: string | null;
}

export async function appointmentForDeposit(
  db: TenantDb,
  appointmentId: string,
): Promise<AppointmentForDeposit | null> {
  const [row] = await db
    .select({
      id: appointments.id,
      price: appointments.price,
      clientId: appointments.clientId,
      depositStatus: appointments.depositStatus,
      treatmentDepositMode: treatments.depositMode,
      treatmentDepositValue: treatments.depositValue,
      treatmentName: treatments.name,
      clientEmail: clients.email,
      clientPhone: clients.phone,
      clientFirstName: clients.firstName,
    })
    .from(appointments)
    .innerJoin(treatments, eq(appointments.treatmentId, treatments.id))
    .leftJoin(clients, eq(appointments.clientId, clients.id))
    .where(eq(appointments.id, appointmentId))
    .limit(1);
  return row ?? null;
}

export async function insertDeposit(
  db: TenantDb,
  data: {
    appointmentId: string;
    provider: string;
    amount: number;
    status: string;
    mpPreferenceId?: string | null;
    externalReference?: string | null;
    initPoint?: string | null;
    expiresAt?: Date | null;
  },
): Promise<AppointmentDeposit> {
  const [row] = await db
    .insert(appointmentDeposits)
    .values({
      appointmentId: data.appointmentId,
      provider: data.provider,
      amount: String(data.amount),
      status: data.status,
      mpPreferenceId: data.mpPreferenceId ?? null,
      externalReference: data.externalReference ?? null,
      initPoint: data.initPoint ?? null,
      expiresAt: data.expiresAt ?? null,
    })
    .returning();
  return row!;
}

export async function findById(db: TenantDb, id: string): Promise<AppointmentDeposit | null> {
  const [row] = await db.select().from(appointmentDeposits).where(eq(appointmentDeposits.id, id)).limit(1);
  return row ?? null;
}

export async function findByExternalReference(
  db: TenantDb,
  externalReference: string,
): Promise<AppointmentDeposit | null> {
  const [row] = await db
    .select()
    .from(appointmentDeposits)
    .where(eq(appointmentDeposits.externalReference, externalReference))
    .limit(1);
  return row ?? null;
}

// Seña pendiente (online) vigente de un turno, si existe.
export async function findActivePendingByAppointment(
  db: TenantDb,
  appointmentId: string,
): Promise<AppointmentDeposit | null> {
  const [row] = await db
    .select()
    .from(appointmentDeposits)
    .where(
      and(
        eq(appointmentDeposits.appointmentId, appointmentId),
        eq(appointmentDeposits.status, 'pending'),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function latestByAppointment(
  db: TenantDb,
  appointmentId: string,
): Promise<AppointmentDeposit | null> {
  const [row] = await db
    .select()
    .from(appointmentDeposits)
    .where(eq(appointmentDeposits.appointmentId, appointmentId))
    .orderBy(sql`${appointmentDeposits.createdAt} DESC`)
    .limit(1);
  return row ?? null;
}

export async function setAppointmentDepositMeta(
  db: TenantDb,
  appointmentId: string,
  data: { status: string; amount?: number | null },
): Promise<void> {
  await db
    .update(appointments)
    .set({
      depositStatus: data.status,
      ...(data.amount !== undefined ? { depositAmount: data.amount == null ? null : String(data.amount) } : {}),
    })
    .where(eq(appointments.id, appointmentId));
}

// Aprueba una seña de forma ATÓMICA e IDEMPOTENTE: marca el deposit approved,
// registra un appointment_payment (para que la caja descuente el saldo) y setea
// deposit_status='paid' en el turno. Si el deposit ya estaba approved, no hace
// nada (guard por status) y devuelve false. Devuelve true si aplicó el cambio.
export async function markApprovedAtomic(
  db: TenantDb,
  data: { depositId: string; appointmentId: string; amount: string; method: string; mpPaymentId?: string | null },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Guard idempotente: solo transiciona desde 'pending' (o 'rejected'/'expired'
    // si el pago finalmente entró). NUNCA re-procesa un 'approved'.
    const [claimed] = await tx
      .update(appointmentDeposits)
      .set({
        status: 'approved',
        paidAt: new Date(),
        mpPaymentId: data.mpPaymentId ?? null,
      })
      .where(
        and(
          eq(appointmentDeposits.id, data.depositId),
          inArray(appointmentDeposits.status, ['pending', 'rejected', 'expired']),
        ),
      )
      .returning({ id: appointmentDeposits.id });

    if (!claimed) return false; // ya estaba approved: nada que hacer

    await tx.insert(appointmentPayments).values({
      appointmentId: data.appointmentId,
      amount: data.amount,
      method: data.method,
      notes: 'Seña',
    });

    await tx
      .update(appointments)
      .set({
        depositStatus: 'paid',
        amountPaid: sql`${appointments.amountPaid} + ${data.amount}::numeric`,
        paymentStatus: sql`CASE
          WHEN ${appointments.price} IS NULL THEN ${appointments.paymentStatus}
          WHEN ${appointments.amountPaid} + ${data.amount}::numeric >= ${appointments.price} THEN 'paid'
          ELSE 'partial'
        END`,
        // Pay-to-book: si el turno era un HOLD de auto-reserva (payment_pending),
        // el pago lo confirma. El pago reemplaza la aprobación manual.
        bookingStatus: sql`CASE WHEN ${appointments.bookingStatus} = 'payment_pending' THEN 'approved' ELSE ${appointments.bookingStatus} END`,
      })
      .where(eq(appointments.id, data.appointmentId));

    return true;
  });
}

// Libera el cupo de un HOLD de auto-reserva no pagado: borra el turno si sigue en
// 'payment_pending' y sin pagos (la seña 'expired' cascadea). Devuelve true si lo
// liberó. No toca turnos ya confirmados ni turnos del staff.
export async function releaseBookingHold(db: TenantDb, appointmentId: string): Promise<boolean> {
  const [row] = await db
    .delete(appointments)
    .where(
      and(
        eq(appointments.id, appointmentId),
        eq(appointments.bookingStatus, 'payment_pending'),
        sql`${appointments.amountPaid} = 0`,
      ),
    )
    .returning({ id: appointments.id });
  return Boolean(row);
}

export async function setStatus(db: TenantDb, depositId: string, status: string): Promise<void> {
  await db.update(appointmentDeposits).set({ status }).where(eq(appointmentDeposits.id, depositId));
}

// Completa las referencias de MP tras crear la preferencia (el id del deposit
// forma parte del external_reference, por eso se setea en un segundo paso).
export async function setMpMeta(
  db: TenantDb,
  depositId: string,
  data: { mpPreferenceId: string; externalReference: string; initPoint: string },
): Promise<void> {
  await db
    .update(appointmentDeposits)
    .set({
      mpPreferenceId: data.mpPreferenceId,
      externalReference: data.externalReference,
      initPoint: data.initPoint,
    })
    .where(eq(appointmentDeposits.id, depositId));
}

// Reversa ATÓMICA de una seña reembolsada: marca el deposit refunded, borra el
// appointment_payment de la seña y revierte amountPaid + paymentStatus. La caja
// del día correspondiente deja de ver ese cobro. Idempotente: solo actúa si el
// deposit estaba 'approved'.
export async function reverseDepositAtomic(
  db: TenantDb,
  data: { depositId: string; appointmentId: string; amount: string; refundAmount: number },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(appointmentDeposits)
      .set({ status: 'refunded', refundedAt: new Date(), refundAmount: String(data.refundAmount) })
      .where(and(eq(appointmentDeposits.id, data.depositId), eq(appointmentDeposits.status, 'approved')))
      .returning({ id: appointmentDeposits.id });

    if (!claimed) return false;

    // Borra UNA fila de pago de la seña (match por turno + método + monto + nota).
    const [pay] = await tx
      .select({ id: appointmentPayments.id })
      .from(appointmentPayments)
      .where(
        and(
          eq(appointmentPayments.appointmentId, data.appointmentId),
          eq(appointmentPayments.amount, data.amount),
          eq(appointmentPayments.notes, 'Seña'),
        ),
      )
      .limit(1);
    if (pay) {
      await tx.delete(appointmentPayments).where(eq(appointmentPayments.id, pay.id));
    }

    await tx
      .update(appointments)
      .set({
        depositStatus: 'refunded',
        amountPaid: sql`GREATEST(0, ${appointments.amountPaid} - ${data.amount}::numeric)`,
        paymentStatus: sql`CASE
          WHEN ${appointments.price} IS NULL THEN ${appointments.paymentStatus}
          WHEN ${appointments.amountPaid} - ${data.amount}::numeric <= 0 THEN 'unpaid'
          WHEN ${appointments.amountPaid} - ${data.amount}::numeric >= ${appointments.price} THEN 'paid'
          ELSE 'partial'
        END`,
      })
      .where(eq(appointments.id, data.appointmentId));

    return true;
  });
}

export async function markRefunded(
  db: TenantDb,
  depositId: string,
  refundAmount: number,
): Promise<void> {
  await db
    .update(appointmentDeposits)
    .set({ status: 'refunded', refundedAt: new Date(), refundAmount: String(refundAmount) })
    .where(eq(appointmentDeposits.id, depositId));
}

// Señas online pendientes vencidas (para el job de expiración). Devuelve filas
// con provider='mercadopago', status='pending' y expires_at pasado.
export async function findExpiredPending(db: TenantDb, now: Date): Promise<AppointmentDeposit[]> {
  return db
    .select()
    .from(appointmentDeposits)
    .where(
      and(
        eq(appointmentDeposits.provider, 'mercadopago'),
        eq(appointmentDeposits.status, 'pending'),
        lt(appointmentDeposits.expiresAt, now),
      ),
    );
}

// Señas online pendientes NO vencidas (para conciliación de webhooks perdidos).
export async function findPendingForReconciliation(db: TenantDb): Promise<AppointmentDeposit[]> {
  return db
    .select()
    .from(appointmentDeposits)
    .where(
      and(eq(appointmentDeposits.provider, 'mercadopago'), eq(appointmentDeposits.status, 'pending')),
    );
}
