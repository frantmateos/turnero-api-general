import type { TenantDb } from '../../db/index.js';
import { settings, type Setting } from '../../db/tenant/schema.js';

export function findAll(db: TenantDb): Promise<Setting[]> {
  return db.select().from(settings).orderBy(settings.key);
}

export async function upsert(db: TenantDb, key: string, value: string): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } });
}
