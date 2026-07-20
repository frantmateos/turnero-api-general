import { and, desc, eq, sql } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import {
  appointments,
  clients,
  clinicClosedDates,
  clinicHours,
  employeeTreatments,
  employees,
  settings,
  treatmentRooms,
  treatments,
  type ClinicClosedDate,
} from '../../db/tenant/schema.js';

export async function getSettingValue(db: TenantDb, key: string): Promise<string | undefined> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1);
  return row?.value;
}

// Lista solicitudes de auto-reserva (source = self_booking) por estado, con los
// datos denormalizados que la agenda necesita para mostrarlas.
export function listRequests(db: TenantDb, status: 'pending' | 'approved' | 'rejected') {
  return db
    .select({
      id: appointments.id,
      datetime: appointments.datetime,
      durationMinutes: appointments.durationMinutes,
      room: appointments.room,
      bookingStatus: appointments.bookingStatus,
      treatmentId: appointments.treatmentId,
      treatmentName: treatments.name,
      clientId: appointments.clientId,
      clientName: sql<string | null>`nullif(trim(concat(${clients.firstName}, ' ', ${clients.lastName})), '')`,
      clientPhone: clients.phone,
      employeeId: appointments.employeeId,
      employeeName: sql<string | null>`nullif(trim(concat(${employees.firstName}, ' ', ${employees.lastName})), '')`,
      notes: appointments.notes,
      createdAt: appointments.createdAt,
    })
    .from(appointments)
    .leftJoin(treatments, eq(appointments.treatmentId, treatments.id))
    .leftJoin(clients, eq(appointments.clientId, clients.id))
    .leftJoin(employees, eq(appointments.employeeId, employees.id))
    .where(
      and(eq(appointments.source, 'self_booking'), eq(appointments.bookingStatus, status)),
    )
    .orderBy(desc(appointments.createdAt));
}

// Datos para el email de aprobación/rechazo al paciente.
export async function requestNotificationData(db: TenantDb, id: string) {
  const [row] = await db
    .select({
      email: clients.email,
      firstName: clients.firstName,
      datetime: appointments.datetime,
      durationMinutes: appointments.durationMinutes,
      treatmentName: treatments.name,
    })
    .from(appointments)
    .leftJoin(clients, eq(appointments.clientId, clients.id))
    .leftJoin(treatments, eq(appointments.treatmentId, treatments.id))
    .where(eq(appointments.id, id))
    .limit(1);
  return row;
}

// Aprueba una solicitud pendiente. Solo actúa sobre filas 'pending' para no
// re-aprobar algo ya resuelto.
export async function approveRequest(db: TenantDb, id: string): Promise<boolean> {
  const rows = await db
    .update(appointments)
    .set({ bookingStatus: 'approved' })
    .where(and(eq(appointments.id, id), eq(appointments.bookingStatus, 'pending')))
    .returning({ id: appointments.id });
  return rows.length > 0;
}

// Rechaza (borra) una solicitud pendiente, liberando el slot. El cascade de FK
// elimina manage-tokens/holds/consents asociados. Una pendiente nunca tiene
// cobros, así que el borrado es seguro.
export async function rejectRequest(db: TenantDb, id: string): Promise<boolean> {
  const rows = await db
    .delete(appointments)
    .where(and(eq(appointments.id, id), eq(appointments.bookingStatus, 'pending')))
    .returning({ id: appointments.id });
  return rows.length > 0;
}

export function listClosedDates(db: TenantDb): Promise<ClinicClosedDate[]> {
  return db.select().from(clinicClosedDates).orderBy(clinicClosedDates.date);
}

export async function createClosedDate(
  db: TenantDb,
  data: { date: string; reason: string | null },
): Promise<ClinicClosedDate> {
  const [row] = await db
    .insert(clinicClosedDates)
    .values(data)
    .onConflictDoUpdate({ target: clinicClosedDates.date, set: { reason: data.reason } })
    .returning();
  return row!;
}

export async function deleteClosedDate(db: TenantDb, id: string): Promise<boolean> {
  const rows = await db
    .delete(clinicClosedDates)
    .where(eq(clinicClosedDates.id, id))
    .returning({ id: clinicClosedDates.id });
  return rows.length > 0;
}

// ── Horario semanal ──────────────────────────────────────────────────────────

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

export async function replaceClinicHours(
  db: TenantDb,
  entries: { weekday: number; startTime: string; endTime: string; capacity?: number | null }[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(clinicHours);
    if (entries.length) await tx.insert(clinicHours).values(entries);
  });
}

// ── Camillas / operadores por servicio ───────────────────────────────────────

export async function getTreatmentRooms(db: TenantDb, treatmentId: string): Promise<number[]> {
  const rows = await db
    .select({ room: treatmentRooms.room })
    .from(treatmentRooms)
    .where(eq(treatmentRooms.treatmentId, treatmentId));
  return rows.map((r) => r.room).sort((a, b) => a - b);
}

export async function replaceTreatmentRooms(
  db: TenantDb,
  treatmentId: string,
  rooms: number[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(treatmentRooms).where(eq(treatmentRooms.treatmentId, treatmentId));
    if (rooms.length) {
      await tx.insert(treatmentRooms).values(rooms.map((room) => ({ treatmentId, room })));
    }
  });
}

// Tope de turnos en paralelo del servicio. NULL = sin límite propio.
export async function getTreatmentMaxConcurrent(
  db: TenantDb,
  treatmentId: string,
): Promise<number | null> {
  const [row] = await db
    .select({ maxConcurrent: treatments.maxConcurrent })
    .from(treatments)
    .where(eq(treatments.id, treatmentId))
    .limit(1);
  return row?.maxConcurrent ?? null;
}

// Setea el tope (o lo limpia con NULL). Devuelve false si el servicio no existe.
export async function setTreatmentMaxConcurrent(
  db: TenantDb,
  treatmentId: string,
  maxConcurrent: number | null,
): Promise<boolean> {
  const rows = await db
    .update(treatments)
    .set({ maxConcurrent })
    .where(eq(treatments.id, treatmentId))
    .returning({ id: treatments.id });
  return rows.length > 0;
}

export async function getTreatmentOperators(
  db: TenantDb,
  treatmentId: string,
): Promise<string[]> {
  const rows = await db
    .select({ employeeId: employeeTreatments.employeeId })
    .from(employeeTreatments)
    .where(eq(employeeTreatments.treatmentId, treatmentId));
  return rows.map((r) => r.employeeId);
}

export async function replaceTreatmentOperators(
  db: TenantDb,
  treatmentId: string,
  employeeIds: string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(employeeTreatments).where(eq(employeeTreatments.treatmentId, treatmentId));
    if (employeeIds.length) {
      await tx
        .insert(employeeTreatments)
        .values(employeeIds.map((employeeId) => ({ employeeId, treatmentId })));
    }
  });
}
