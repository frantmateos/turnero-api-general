import { and, eq, gt, gte, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import type { TenantDb, TenantDbOrTx } from '../../db/index.js';
import {
  appointments,
  bookingConsents,
  bookingManageTokens,
  clients,
  clinicClosedDates,
  clinicHours,
  employeeSchedules,
  employeeTimeOff,
  employeeTreatments,
  employees,
  settings,
  treatmentRooms,
  treatments,
  type Client,
} from '../../db/tenant/schema.js';

export async function getSettingValue(db: TenantDb, key: string): Promise<string | undefined> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1);
  return row?.value;
}

// Intervalo ocupado (turno existente o hold activo) para el cálculo de slots.
export interface OccupiedInterval {
  start: Date;
  durationMinutes: number;
  room: number | null;
  employeeId: string | null;
  treatmentId: string;
  serviceUnitIndex: number | null;
}

export interface BookableTreatment {
  id: string;
  name: string;
  durationMinutes: number;
  price: string;
  maxConcurrent: number | null;
  // Override de seña por servicio (para el pay-to-book de la auto-reserva).
  depositMode: string | null;
  depositValue: string | null;
}

// Tratamientos activos ofrecibles. Si `allowed` es una lista, se filtra por ella.
export async function listBookableTreatments(
  db: TenantDb,
  allowed: 'all' | string[],
): Promise<BookableTreatment[]> {
  const conds = [eq(treatments.active, true)];
  if (allowed !== 'all') {
    if (allowed.length === 0) return [];
    conds.push(inArray(treatments.id, allowed));
  }
  return db
    .select({
      id: treatments.id,
      name: treatments.name,
      durationMinutes: treatments.durationMinutes,
      price: treatments.price,
      maxConcurrent: treatments.maxConcurrent,
      depositMode: treatments.depositMode,
      depositValue: treatments.depositValue,
    })
    .from(treatments)
    .where(and(...conds))
    .orderBy(treatments.name);
}

export async function treatmentById(
  db: TenantDb,
  id: string,
): Promise<BookableTreatment | undefined> {
  const [row] = await db
    .select({
      id: treatments.id,
      name: treatments.name,
      durationMinutes: treatments.durationMinutes,
      price: treatments.price,
      maxConcurrent: treatments.maxConcurrent,
      depositMode: treatments.depositMode,
      depositValue: treatments.depositValue,
    })
    .from(treatments)
    .where(and(eq(treatments.id, id), eq(treatments.active, true)))
    .limit(1);
  return row;
}

// Empleadas activas elegibles para un tratamiento (modo professional).
export async function listEligibleEmployees(db: TenantDb, treatmentId: string) {
  return db
    .select({
      id: employees.id,
      firstName: employees.firstName,
      lastName: employees.lastName,
    })
    .from(employees)
    .innerJoin(employeeTreatments, eq(employeeTreatments.employeeId, employees.id))
    .where(and(eq(employees.active, true), eq(employeeTreatments.treatmentId, treatmentId)))
    .orderBy(employees.firstName);
}

// Turnos no-absent que caen en [dayStart, dayEnd). Fuente de ocupación para el
// motor de disponibilidad.
export async function occupiedForDay(
  db: TenantDb,
  dayStart: Date,
  dayEnd: Date,
  excludeAppointmentId: string | null = null,
): Promise<OccupiedInterval[]> {
  const conds = [
    ne(appointments.attendance, 'absent'),
    isNull(appointments.cancelledAt),
    gte(appointments.datetime, dayStart),
    lt(appointments.datetime, dayEnd),
  ];
  // Reprogramación: no contar el propio turno como ocupación.
  if (excludeAppointmentId) conds.push(ne(appointments.id, excludeAppointmentId));
  return db
    .select({
      start: appointments.datetime,
      durationMinutes: appointments.durationMinutes,
      room: appointments.room,
      employeeId: appointments.employeeId,
      treatmentId: appointments.treatmentId,
      serviceUnitIndex: appointments.serviceUnitIndex,
    })
    .from(appointments)
    .where(and(...conds));
}

export function schedulesForWeekday(db: TenantDb, weekday: number, employeeIds: string[]) {
  if (employeeIds.length === 0) return Promise.resolve([]);
  return db
    .select({
      employeeId: employeeSchedules.employeeId,
      startTime: employeeSchedules.startTime,
      endTime: employeeSchedules.endTime,
    })
    .from(employeeSchedules)
    .where(
      and(eq(employeeSchedules.weekday, weekday), inArray(employeeSchedules.employeeId, employeeIds)),
    );
}

// employeeIds de vacaciones/franco en la fecha dada (rango inclusivo).
export async function employeesOffOnDate(
  db: TenantDb,
  date: string,
  employeeIds: string[],
): Promise<Set<string>> {
  if (employeeIds.length === 0) return new Set();
  const rows = await db
    .select({ employeeId: employeeTimeOff.employeeId })
    .from(employeeTimeOff)
    .where(
      and(
        inArray(employeeTimeOff.employeeId, employeeIds),
        sql`${employeeTimeOff.startDate} <= ${date}`,
        sql`${employeeTimeOff.endDate} >= ${date}`,
      ),
    );
  return new Set(rows.map((r) => r.employeeId));
}

// Horario semanal de la clínica (todas las filas). El motor arma las ventanas
// por weekday; si no hay ninguna fila, el service cae al horario plano.
export function getClinicHours(db: TenantDb) {
  return db
    .select({
      weekday: clinicHours.weekday,
      startTime: clinicHours.startTime,
      endTime: clinicHours.endTime,
      capacity: clinicHours.capacity,
    })
    .from(clinicHours)
    .orderBy(clinicHours.weekday, clinicHours.startTime);
}

// Camillas habilitadas para un servicio. Vacío = todas.
export async function allowedRoomsForTreatment(
  db: TenantDb,
  treatmentId: string,
): Promise<number[]> {
  const rows = await db
    .select({ room: treatmentRooms.room })
    .from(treatmentRooms)
    .where(eq(treatmentRooms.treatmentId, treatmentId));
  return rows.map((r) => r.room);
}

export async function isClosedDate(db: TenantDb, date: string): Promise<boolean> {
  const [row] = await db
    .select({ id: clinicClosedDates.id })
    .from(clinicClosedDates)
    .where(eq(clinicClosedDates.date, date))
    .limit(1);
  return Boolean(row);
}

// ── Clientes: find-or-create por teléfono normalizado ─────────────────────────

// Busca clientes cuyo teléfono (solo dígitos) contiene los últimos `digits` del
// número buscado. Acota el scan; el match exacto se resuelve en JS.
export async function findClientsByPhoneDigits(
  db: TenantDb,
  lastDigits: string,
): Promise<Client[]> {
  return db
    .select()
    .from(clients)
    .where(
      and(
        isNull(clients.deletedAt),
        sql`regexp_replace(coalesce(${clients.phone}, ''), '\\D', '', 'g') LIKE ${'%' + lastDigits}`,
      ),
    );
}

export async function createClient(
  db: TenantDbOrTx,
  data: { firstName: string; lastName: string; phone: string; email: string | null },
): Promise<Client> {
  const [row] = await db.insert(clients).values(data).returning();
  return row!;
}

// Inserta el turno auto-reservado (pending). Puede lanzar violación del
// exclusion constraint (código '23P01') si la camilla se ocupó en la carrera.
export async function insertBookingAppointment(
  db: TenantDbOrTx,
  data: {
    clientId: string;
    treatmentId: string;
    employeeId: string | null;
    room: number;
    serviceUnitIndex: number | null;
    datetime: Date;
    durationMinutes: number;
    price: string;
    notes: string | null;
    bookingStatus: 'pending' | 'approved' | 'payment_pending';
  },
): Promise<string> {
  const [row] = await db
    .insert(appointments)
    .values({
      clientId: data.clientId,
      treatmentId: data.treatmentId,
      employeeId: data.employeeId,
      room: data.room,
      serviceUnitIndex: data.serviceUnitIndex,
      datetime: data.datetime,
      durationMinutes: data.durationMinutes,
      attendance: 'expected',
      paymentStatus: 'unpaid',
      amountPaid: '0',
      price: data.price,
      notes: data.notes,
      source: 'self_booking',
      bookingStatus: data.bookingStatus,
    })
    .returning({ id: appointments.id });
  return row!.id;
}

// Cancela un turno auto-reservado (autogestión). Lo marca absent + rejected para
// liberar el slot conservando el registro.
export async function cancelAppointment(db: TenantDb, appointmentId: string): Promise<void> {
  await db
    .update(appointments)
    .set({ attendance: 'absent', bookingStatus: 'rejected' })
    .where(eq(appointments.id, appointmentId));
}

// ── Manage tokens + consent ────────────────────────────────────────────────────

export async function insertManageToken(
  db: TenantDbOrTx,
  data: { appointmentId: string; tokenHash: string; expiresAt: Date },
): Promise<void> {
  await db.insert(bookingManageTokens).values(data);
}

export async function findAppointmentByManageToken(db: TenantDb, tokenHash: string, now: Date) {
  const [row] = await db
    .select({
      appointmentId: bookingManageTokens.appointmentId,
      datetime: appointments.datetime,
      durationMinutes: appointments.durationMinutes,
      bookingStatus: appointments.bookingStatus,
      attendance: appointments.attendance,
      treatmentId: appointments.treatmentId,
      treatmentName: treatments.name,
      maxConcurrent: treatments.maxConcurrent,
    })
    .from(bookingManageTokens)
    .innerJoin(appointments, eq(appointments.id, bookingManageTokens.appointmentId))
    .leftJoin(treatments, eq(treatments.id, appointments.treatmentId))
    .where(and(eq(bookingManageTokens.tokenHash, tokenHash), gt(bookingManageTokens.expiresAt, now)))
    .limit(1);
  return row;
}

// Mueve un turno auto-reservado (reprogramación). Resetea recordatorio/confirmación.
export async function moveAppointment(
  db: TenantDbOrTx,
  appointmentId: string,
  data: { datetime: Date; room: number; employeeId: string | null; serviceUnitIndex: number | null },
): Promise<void> {
  await db
    .update(appointments)
    .set({
      datetime: data.datetime,
      room: data.room,
      employeeId: data.employeeId,
      serviceUnitIndex: data.serviceUnitIndex,
      reminderSentAt: null,
      confirmationStatus: 'none',
      confirmationAt: null,
    })
    .where(eq(appointments.id, appointmentId));
}

export async function insertConsent(
  db: TenantDbOrTx,
  data: {
    appointmentId: string;
    clientId: string | null;
    consentVersion: string;
    consentText: string;
    ip: string | null;
    userAgent: string | null;
  },
): Promise<void> {
  await db.insert(bookingConsents).values(data);
}
