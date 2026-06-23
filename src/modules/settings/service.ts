import type { Static } from '@sinclair/typebox';
import type { TenantDb } from '../../db/index.js';
import * as repo from './repository.js';
import type { UpdateSettingsBody } from './schema.js';

export async function get(db: TenantDb): Promise<Record<string, string>> {
  const rows = await repo.findAll(db);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export async function update(
  db: TenantDb,
  updates: Static<typeof UpdateSettingsBody>,
): Promise<Record<string, string>> {
  await Promise.all(updates.map(({ key, value }) => repo.upsert(db, key, value)));
  return get(db);
}
