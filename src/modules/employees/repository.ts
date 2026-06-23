import { and, eq } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import { employees, type Employee } from '../../db/tenant/schema.js';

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
