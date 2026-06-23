import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import { toMoney } from '../../lib/money.js';
import type { TenantDb } from '../../db/index.js';
import type { Treatment } from '../../db/tenant/schema.js';
import * as repo from './repository.js';
import type { CreateTreatmentBody, UpdateTreatmentBody } from './schema.js';

export function list(db: TenantDb): Promise<Treatment[]> {
  return repo.listActive(db);
}

export function create(db: TenantDb, data: Static<typeof CreateTreatmentBody>): Promise<Treatment> {
  return repo.create(db, { ...data, price: toMoney(data.price) });
}

export async function update(
  db: TenantDb,
  id: string,
  data: Static<typeof UpdateTreatmentBody>,
): Promise<Treatment> {
  const { price, ...rest } = data;
  const row = await repo.update(db, id, {
    ...rest,
    ...(price !== undefined ? { price: toMoney(price) } : {}),
  });
  if (!row) throw Errors.notFound('Tratamiento no encontrado', 'TREATMENT_NOT_FOUND');
  return row;
}

export async function remove(db: TenantDb, id: string): Promise<Treatment> {
  const row = await repo.softDelete(db, id);
  if (!row) throw Errors.notFound('Tratamiento no encontrado', 'TREATMENT_NOT_FOUND');
  return row;
}
