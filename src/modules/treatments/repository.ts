import { and, eq } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import { treatments, type Treatment } from '../../db/tenant/schema.js';

type NewTreatment = typeof treatments.$inferInsert;

export function listActive(db: TenantDb): Promise<Treatment[]> {
  return db.select().from(treatments).where(eq(treatments.active, true)).orderBy(treatments.name);
}

export async function findById(db: TenantDb, id: string): Promise<Treatment | undefined> {
  const [row] = await db.select().from(treatments).where(eq(treatments.id, id)).limit(1);
  return row;
}

export async function create(db: TenantDb, data: NewTreatment): Promise<Treatment> {
  const [row] = await db.insert(treatments).values(data).returning();
  return row!;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Partial<NewTreatment>,
): Promise<Treatment | undefined> {
  const [row] = await db.update(treatments).set(data).where(eq(treatments.id, id)).returning();
  return row;
}

export async function softDelete(db: TenantDb, id: string): Promise<Treatment | undefined> {
  const [row] = await db
    .update(treatments)
    .set({ active: false })
    .where(and(eq(treatments.id, id), eq(treatments.active, true)))
    .returning();
  return row;
}
