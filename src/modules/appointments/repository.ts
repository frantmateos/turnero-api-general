import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { dateRange, dayRange } from '../../lib/date-range.js';
import type { TenantDb, TenantDbOrTx } from '../../db/index.js';
import {
  appointmentPayments,
  appointments,
  clients,
  employees,
  packageTreatments,
  packages,
  reminderMessages,
  settings,
  treatments,
  type Appointment,
  type AppointmentPayment,
} from '../../db/tenant/schema.js';

type NewAppointment = typeof appointments.$inferInsert;
type NewPayment = typeof appointmentPayments.$inferInsert;

const appointmentSelection = {
  id: appointments.id,
  datetime: appointments.datetime,
  durationMinutes: appointments.durationMinutes,
  room: appointments.room,
  attendance: sql<'expected' | 'present' | 'absent'>`${appointments.attendance}`,
  paymentStatus: sql<'unpaid' | 'partial' | 'paid' | 'covered_by_package'>`${appointments.paymentStatus}`,
  confirmationStatus: sql<'none' | 'confirmed' | 'declined'>`${appointments.confirmationStatus}`,
  confirmationAt: appointments.confirmationAt,
  // Último recordatorio de WhatsApp vigente del turno. NULL = todavía no se
  // envió; con esto la agenda distingue "enviado sin respuesta" y "falló" sin
  // esperar la respuesta del paciente. Mismo criterio que las estadísticas:
  // las filas superseded y skipped no cuentan como mensajes reales.
  reminderStatus: sql<'sent' | 'delivered' | 'read' | 'failed' | null>`(
    SELECT rm.status FROM reminder_messages rm
    WHERE rm.appointment_id = ${appointments.id}
      AND NOT rm.superseded
      AND rm.status <> 'skipped'
    ORDER BY rm.created_at DESC
    LIMIT 1
  )`,
  reminderLastSentAt: sql<string | null>`(
    SELECT to_char(rm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    FROM reminder_messages rm
    WHERE rm.appointment_id = ${appointments.id}
      AND NOT rm.superseded
      AND rm.status <> 'skipped'
    ORDER BY rm.created_at DESC
    LIMIT 1
  )`,
  amountPaid: appointments.amountPaid,
  pendingBalance: sql<string>`CASE
    WHEN ${appointments.paymentStatus} = 'covered_by_package' THEN '0'
    WHEN ${appointments.price} IS NULL THEN '0'
    ELSE GREATEST(0, ${appointments.price} - ${appointments.amountPaid})::text
  END`,
  // Estado de la seña denormalizado (para el indicador visual en la agenda).
  depositStatus: sql<'none' | 'pending' | 'paid' | 'refunded' | 'expired'>`${appointments.depositStatus}`,
  depositAmount: appointments.depositAmount,
  price: appointments.price,
  notes: appointments.notes,
  packageId: appointments.packageId,
  clientId: appointments.clientId,
  clientFirstName: clients.firstName,
  clientLastName: clients.lastName,
  clientPhone: clients.phone,
  treatmentId: appointments.treatmentId,
  treatmentName: treatments.name,
  employeeId: appointments.employeeId,
  employeeName: employees.firstName,
  employeeColor: employees.color,
};

function baseSelect(db: TenantDb) {
  return db
    .select(appointmentSelection)
    .from(appointments)
    .leftJoin(clients, eq(clients.id, appointments.clientId))
    .leftJoin(treatments, eq(treatments.id, appointments.treatmentId))
    .leftJoin(employees, eq(employees.id, appointments.employeeId));
}

export function list(db: TenantDb, filters: { date?: string; from?: string; to?: string }) {
  // Los turnos cancelados (soft-cancel) no aparecen en la agenda activa.
  const conds: SQL[] = [isNull(appointments.cancelledAt)];
  if (filters.date) conds.push(...dayRange(appointments.datetime, filters.date));
  conds.push(...dateRange(appointments.datetime, filters.from, filters.to));

  return baseSelect(db).where(and(...conds)).orderBy(appointments.datetime);
}

export async function findDetailed(db: TenantDb, id: string) {
  const [row] = await baseSelect(db).where(eq(appointments.id, id)).limit(1);
  return row;
}

export async function findRaw(db: TenantDbOrTx, id: string): Promise<Appointment | undefined> {
  const [row] = await db.select().from(appointments).where(eq(appointments.id, id)).limit(1);
  return row;
}

export function paymentsForAppointments(db: TenantDb, appointmentIds: string[]) {
  if (appointmentIds.length === 0) return Promise.resolve([] as AppointmentPayment[]);
  return db
    .select()
    .from(appointmentPayments)
    .where(inArray(appointmentPayments.appointmentId, appointmentIds))
    .orderBy(appointmentPayments.date);
}

export function paymentsForAppointment(db: TenantDb, appointmentId: string) {
  return db
    .select()
    .from(appointmentPayments)
    .where(eq(appointmentPayments.appointmentId, appointmentId))
    .orderBy(appointmentPayments.date);
}

export async function create(db: TenantDb, data: NewAppointment): Promise<Appointment> {
  const [row] = await db.insert(appointments).values(data).returning();
  return row!;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Partial<NewAppointment>,
): Promise<Appointment | undefined> {
  const [row] = await db
    .update(appointments)
    .set(data)
    .where(eq(appointments.id, id))
    .returning();
  return row;
}

// Invalida los recordatorios de WhatsApp del turno (al reprogramarlo): las
// filas superseded dejan de contar como claim y el motor re-envía contra la
// fecha nueva en su próxima corrida.
export async function supersedeReminders(db: TenantDb, appointmentId: string): Promise<void> {
  await db
    .update(reminderMessages)
    .set({ superseded: true })
    .where(
      and(eq(reminderMessages.appointmentId, appointmentId), eq(reminderMessages.superseded, false)),
    );
}

export async function setAttendance(
  db: TenantDbOrTx,
  id: string,
  attendance: string,
): Promise<Appointment | undefined> {
  const [row] = await db
    .update(appointments)
    .set({ attendance })
    .where(eq(appointments.id, id))
    .returning();
  return row;
}

// Ajusta el contador de ausencias del paciente (delta ±1, mínimo 0) y devuelve
// el nuevo valor. Alimenta el auto-bloqueo del booking online.
export async function adjustClientNoShow(
  db: TenantDbOrTx,
  clientId: string,
  delta: number,
): Promise<number> {
  const [row] = await db
    .update(clients)
    .set({ noShowCount: sql`GREATEST(0, ${clients.noShowCount} + ${delta})` })
    .where(eq(clients.id, clientId))
    .returning({ noShowCount: clients.noShowCount });
  return row?.noShowCount ?? 0;
}

export async function blockClientFromBooking(db: TenantDbOrTx, clientId: string): Promise<void> {
  await db
    .update(clients)
    .set({ blockedFromBooking: true })
    .where(eq(clients.id, clientId));
}

// Lee un setting entero del tenant (para el umbral de auto-bloqueo).
export async function settingInt(db: TenantDbOrTx, key: string, fallback: number): Promise<number> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1);
  const n = row ? Number.parseInt(row.value, 10) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export async function remove(db: TenantDbOrTx, id: string): Promise<Appointment | undefined> {
  const [row] = await db
    .delete(appointments)
    .where(and(eq(appointments.id, id), sql`${appointments.amountPaid} = 0`))
    .returning();
  return row;
}

// Soft-cancel: marca el turno como cancelado (sale de la agenda, libera el cupo)
// conservando el registro y la seña cobrada. Solo aplica a turnos activos.
export async function softCancel(db: TenantDbOrTx, id: string): Promise<Appointment | undefined> {
  const [row] = await db
    .update(appointments)
    .set({ cancelledAt: new Date() })
    .where(and(eq(appointments.id, id), isNull(appointments.cancelledAt)))
    .returning();
  return row;
}

// Detects room overlap: an existing appointment (not absent) in the same room
// whose range [start, end) crosses [start, end).
export async function hasOverlap(
  db: TenantDb,
  params: { room: number; start: Date; end: Date; excludeId?: string },
): Promise<boolean> {
  const conds: SQL[] = [
    eq(appointments.room, params.room),
    ne(appointments.attendance, 'absent'),
    isNull(appointments.cancelledAt),
    sql`${appointments.datetime} < ${params.end.toISOString()}`,
    sql`${appointments.datetime} + make_interval(mins => ${appointments.durationMinutes}) > ${params.start.toISOString()}`,
  ];
  if (params.excludeId) conds.push(ne(appointments.id, params.excludeId));

  const [row] = await db
    .select({ id: appointments.id })
    .from(appointments)
    .where(and(...conds))
    .limit(1);
  return Boolean(row);
}

// Atomically inserts payment and syncs amountPaid + paymentStatus.
export async function addPaymentAtomic(
  db: TenantDb,
  data: { appointmentId: string; amount: number; method: string; notes?: string | null },
): Promise<Appointment> {
  const amountStr = String(data.amount);
  return db.transaction(async (tx) => {
    await tx.insert(appointmentPayments).values({
      appointmentId: data.appointmentId,
      amount: amountStr,
      method: data.method,
      notes: data.notes ?? null,
    } as NewPayment);

    const [updated] = await tx
      .update(appointments)
      .set({
        amountPaid: sql`${appointments.amountPaid} + ${amountStr}::numeric`,
        paymentStatus: sql`CASE
          WHEN ${appointments.price} IS NULL THEN ${appointments.paymentStatus}
          WHEN ${appointments.amountPaid} + ${amountStr}::numeric >= ${appointments.price} THEN 'paid'
          ELSE 'partial'
        END`,
      })
      .where(eq(appointments.id, data.appointmentId))
      .returning();

    return updated!;
  });
}

export async function findPaymentById(db: TenantDb, paymentId: string) {
  const [row] = await db
    .select({
      id: appointmentPayments.id,
      appointmentId: appointmentPayments.appointmentId,
      amount: appointmentPayments.amount,
      date: appointmentPayments.date,
    })
    .from(appointmentPayments)
    .where(eq(appointmentPayments.id, paymentId))
    .limit(1);
  return row;
}

// Atomically deletes a payment (scoped to the appointment and to localDate's caja
// day) and reverses amountPaid + paymentStatus. Mirror of addPaymentAtomic.
// Returns the updated appointment, or null if no payment matched (wrong day).
export async function deletePaymentAtomic(
  db: TenantDb,
  data: { appointmentId: string; paymentId: string; localDate: string },
): Promise<Appointment | null> {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(appointmentPayments)
      .where(
        and(
          eq(appointmentPayments.id, data.paymentId),
          eq(appointmentPayments.appointmentId, data.appointmentId),
          ...dayRange(appointmentPayments.date, data.localDate),
        ),
      )
      .returning({ amount: appointmentPayments.amount });

    if (!deleted) return null;

    const amountStr = String(deleted.amount);
    const [updated] = await tx
      .update(appointments)
      .set({
        amountPaid: sql`GREATEST(0, ${appointments.amountPaid} - ${amountStr}::numeric)`,
        paymentStatus: sql`CASE
          WHEN ${appointments.price} IS NULL THEN ${appointments.paymentStatus}
          WHEN ${appointments.amountPaid} - ${amountStr}::numeric <= 0 THEN 'unpaid'
          WHEN ${appointments.amountPaid} - ${amountStr}::numeric >= ${appointments.price} THEN 'paid'
          ELSE 'partial'
        END`,
      })
      .where(eq(appointments.id, data.appointmentId))
      .returning();

    return updated ?? null;
  });
}

// Appointments with attendance=present and pending/partial payment.
// Piso de 12 meses + límite: la lista de impagos crece para siempre; deudas
// más viejas que eso no se gestionan desde esta pantalla.
const PENDING_LOOKBACK = sql`now() - interval '12 months'`;
const PENDING_LIMIT = 100;

export async function pendingPayments(
  db: TenantDb,
  filters: { clientId?: string } = {},
) {
  const conds: SQL[] = [
    eq(appointments.attendance, 'present'),
    inArray(appointments.paymentStatus, ['unpaid', 'partial']),
    isNull(appointments.packageId),
  ];
  // La deuda de un cliente puntual se devuelve completa (barata vía índice);
  // el piso solo acota la lista global.
  if (filters.clientId) conds.push(eq(appointments.clientId, filters.clientId));
  else conds.push(sql`${appointments.datetime} >= ${PENDING_LOOKBACK}`);

  return db
    .select({
      id: appointments.id,
      datetime: appointments.datetime,
      price: appointments.price,
      amountPaid: appointments.amountPaid,
      pendingBalance: sql<string>`GREATEST(0, ${appointments.price} - ${appointments.amountPaid})::text`,
      paymentStatus: sql<'unpaid' | 'partial'>`${appointments.paymentStatus}`,
      clientId: appointments.clientId,
      clientFirstName: clients.firstName,
      clientLastName: clients.lastName,
      clientPhone: clients.phone,
      treatmentName: treatments.name,
      employeeName: employees.firstName,
    })
    .from(appointments)
    .leftJoin(clients, eq(clients.id, appointments.clientId))
    .leftJoin(treatments, eq(treatments.id, appointments.treatmentId))
    .leftJoin(employees, eq(employees.id, appointments.employeeId))
    .where(and(...conds))
    .orderBy(appointments.datetime)
    .limit(filters.clientId ? 1000 : PENDING_LIMIT);
}

export async function treatmentInfo(db: TenantDb, id: string) {
  const [row] = await db
    .select({
      id: treatments.id,
      price: treatments.price,
      durationMinutes: treatments.durationMinutes,
    })
    .from(treatments)
    .where(eq(treatments.id, id))
    .limit(1);
  return row;
}

export async function employeeExists(db: TenantDb, id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: employees.id })
    .from(employees)
    .where(eq(employees.id, id))
    .limit(1);
  return Boolean(row);
}

export async function packageInfo(db: TenantDb, id: string) {
  const [row] = await db
    .select({
      id: packages.id,
      name: packages.name,
      active: packages.active,
      paymentMode: packages.paymentMode,
      usedSessions: packages.usedSessions,
      totalSessions: packages.totalSessions,
    })
    .from(packages)
    .where(eq(packages.id, id))
    .limit(1);
  return row;
}

export async function packageIncludesTreatment(
  db: TenantDb,
  packageId: string,
  treatmentId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: packageTreatments.id })
    .from(packageTreatments)
    .where(
      and(
        eq(packageTreatments.packageId, packageId),
        eq(packageTreatments.treatmentId, treatmentId),
      ),
    )
    .limit(1);
  return Boolean(row);
}
