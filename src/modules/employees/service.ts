import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import type { TenantDb } from '../../db/index.js';
import type { Employee } from '../../db/tenant/schema.js';
import * as repo from './repository.js';
import type { CreateEmployeeBody, UpdateEmployeeBody } from './schema.js';

export function list(db: TenantDb): Promise<Employee[]> {
  return repo.listActive(db);
}

export function create(db: TenantDb, data: Static<typeof CreateEmployeeBody>): Promise<Employee> {
  return repo.create(db, data);
}

export async function update(
  db: TenantDb,
  id: string,
  data: Static<typeof UpdateEmployeeBody>,
): Promise<Employee> {
  const row = await repo.update(db, id, data);
  if (!row) throw Errors.notFound('Empleada no encontrada', 'EMPLOYEE_NOT_FOUND');
  return row;
}

export async function remove(db: TenantDb, id: string): Promise<Employee> {
  const row = await repo.softDelete(db, id);
  if (!row) throw Errors.notFound('Empleada no encontrada', 'EMPLOYEE_NOT_FOUND');
  return row;
}

// ── Scheduling por profesional ────────────────────────────────────────────────

async function ensureExists(db: TenantDb, id: string): Promise<void> {
  const row = await repo.findById(db, id);
  if (!row) throw Errors.notFound('Empleada no encontrada', 'EMPLOYEE_NOT_FOUND');
}

export async function getSchedule(db: TenantDb, id: string) {
  await ensureExists(db, id);
  return repo.getSchedule(db, id);
}

export async function putSchedule(
  db: TenantDb,
  id: string,
  entries: { weekday: number; startTime: string; endTime: string }[],
) {
  await ensureExists(db, id);
  for (const e of entries) {
    if (e.startTime >= e.endTime) {
      throw Errors.badRequest(
        'La hora de inicio debe ser anterior a la de fin',
        'INVALID_SCHEDULE_RANGE',
      );
    }
  }
  await repo.replaceSchedule(db, id, entries);
  return repo.getSchedule(db, id);
}

export async function getEligibleTreatments(db: TenantDb, id: string) {
  await ensureExists(db, id);
  return { treatmentIds: await repo.getEligibleTreatmentIds(db, id) };
}

export async function putTreatments(db: TenantDb, id: string, treatmentIds: string[]) {
  await ensureExists(db, id);
  await repo.replaceTreatments(db, id, treatmentIds);
  return { treatmentIds: await repo.getEligibleTreatmentIds(db, id) };
}

export async function listTimeOff(db: TenantDb, id: string) {
  await ensureExists(db, id);
  return repo.listTimeOff(db, id);
}

export async function createTimeOff(
  db: TenantDb,
  id: string,
  data: { startDate: string; endDate: string; reason: string | null },
) {
  await ensureExists(db, id);
  if (data.startDate > data.endDate) {
    throw Errors.badRequest('La fecha de inicio no puede ser posterior a la de fin', 'INVALID_DATE_RANGE');
  }
  return repo.createTimeOff(db, id, data);
}

export async function deleteTimeOff(db: TenantDb, id: string, offId: string): Promise<void> {
  const ok = await repo.deleteTimeOff(db, id, offId);
  if (!ok) throw Errors.notFound('Período no encontrado', 'TIME_OFF_NOT_FOUND');
}
