import { and, eq } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import { products, type Product } from '../../db/tenant/schema.js';

type NewProduct = typeof products.$inferInsert;

export function listActive(db: TenantDb): Promise<Product[]> {
  return db.select().from(products).where(eq(products.active, true)).orderBy(products.name);
}

// Vitrina pública: activos y marcados para la página de reservas.
export function listCatalog(db: TenantDb): Promise<Product[]> {
  return db
    .select()
    .from(products)
    .where(and(eq(products.active, true), eq(products.showInCatalog, true)))
    .orderBy(products.name);
}

export async function findById(db: TenantDb, id: string): Promise<Product | undefined> {
  const [row] = await db.select().from(products).where(eq(products.id, id)).limit(1);
  return row;
}

export async function create(db: TenantDb, data: NewProduct): Promise<Product> {
  const [row] = await db.insert(products).values(data).returning();
  return row!;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Partial<NewProduct>,
): Promise<Product | undefined> {
  const [row] = await db.update(products).set(data).where(eq(products.id, id)).returning();
  return row;
}

export async function softDelete(db: TenantDb, id: string): Promise<Product | undefined> {
  const [row] = await db
    .update(products)
    .set({ active: false })
    .where(and(eq(products.id, id), eq(products.active, true)))
    .returning();
  return row;
}
