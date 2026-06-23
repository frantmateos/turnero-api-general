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
