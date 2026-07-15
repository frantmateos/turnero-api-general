import { and, eq } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import {
  employeeSchedules,
  employeeTimeOff,
  employeeTreatments,
  employees,
  type Employee,
  type EmployeeSchedule,
  type EmployeeTimeOff,
} from '../../db/tenant/schema.js';

type NewEmployee = typeof employees.$inferInsert;

export function listActive(db: TenantDb): Promise<Employee[]> {
  return db.select().from(employees).where(eq(employees.active, true)).orderBy(employees.firstName);
}

export async function findById(db: TenantDb, id: string): Promise<Employee | undefined> {
  const [row] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  return row;
}

export async function create(db: TenantDb, data: NewEmployee): Promise<Employee> {
  const [row] = await db.insert(employees).values(data).returning();
  return row!;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Partial<NewEmployee>,
): Promise<Employee | undefined> {
  const [row] = await db.update(employees).set(data).where(eq(employees.id, id)).returning();
  return row;
}

export async function softDelete(db: TenantDb, id: string): Promise<Employee | undefined> {
  const [row] = await db
    .update(employees)
    .set({ active: false })
    .where(and(eq(employees.id, id), eq(employees.active, true)))
    .returning();
  return row;
}

// ── Scheduling por profesional ────────────────────────────────────────────────

export function getSchedule(db: TenantDb, employeeId: string): Promise<EmployeeSchedule[]> {
  return db
    .select()
    .from(employeeSchedules)
    .where(eq(employeeSchedules.employeeId, employeeId))
    .orderBy(employeeSchedules.weekday, employeeSchedules.startTime);
}

// Reemplaza el horario completo de la empleada en una transacción (delete + insert).
export async function replaceSchedule(
  db: TenantDb,
  employeeId: string,
  entries: { weekday: number; startTime: string; endTime: string }[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(employeeSchedules).where(eq(employeeSchedules.employeeId, employeeId));
    if (entries.length) {
      await tx
        .insert(employeeSchedules)
        .values(entries.map((e) => ({ employeeId, ...e })));
    }
  });
}

export async function getEligibleTreatmentIds(
  db: TenantDb,
  employeeId: string,
): Promise<string[]> {
  const rows = await db
    .select({ treatmentId: employeeTreatments.treatmentId })
    .from(employeeTreatments)
    .where(eq(employeeTreatments.employeeId, employeeId));
  return rows.map((r) => r.treatmentId);
}

export async function replaceTreatments(
  db: TenantDb,
  employeeId: string,
  treatmentIds: string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(employeeTreatments).where(eq(employeeTreatments.employeeId, employeeId));
    if (treatmentIds.length) {
      await tx
        .insert(employeeTreatments)
        .values(treatmentIds.map((treatmentId) => ({ employeeId, treatmentId })));
    }
  });
}

export function listTimeOff(db: TenantDb, employeeId: string): Promise<EmployeeTimeOff[]> {
  return db
    .select()
    .from(employeeTimeOff)
    .where(eq(employeeTimeOff.employeeId, employeeId))
    .orderBy(employeeTimeOff.startDate);
}

export async function createTimeOff(
  db: TenantDb,
  employeeId: string,
  data: { startDate: string; endDate: string; reason: string | null },
): Promise<EmployeeTimeOff> {
  const [row] = await db
    .insert(employeeTimeOff)
    .values({ employeeId, ...data })
    .returning();
  return row!;
}

export async function deleteTimeOff(
  db: TenantDb,
  employeeId: string,
  id: string,
): Promise<boolean> {
  const rows = await db
    .delete(employeeTimeOff)
    .where(and(eq(employeeTimeOff.id, id), eq(employeeTimeOff.employeeId, employeeId)))
    .returning({ id: employeeTimeOff.id });
  return rows.length > 0;
}
