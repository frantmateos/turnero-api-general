import { and, asc, eq } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import { testimonials, type Testimonial } from '../../db/tenant/schema.js';

type NewTestimonial = typeof testimonials.$inferInsert;

const ordered = [asc(testimonials.sortOrder), asc(testimonials.createdAt)] as const;

export function listAll(db: TenantDb): Promise<Testimonial[]> {
  return db.select().from(testimonials).orderBy(...ordered);
}

export function listActive(db: TenantDb): Promise<Testimonial[]> {
  return db.select().from(testimonials).where(eq(testimonials.active, true)).orderBy(...ordered);
}

export async function findById(db: TenantDb, id: string): Promise<Testimonial | undefined> {
  const [row] = await db.select().from(testimonials).where(eq(testimonials.id, id)).limit(1);
  return row;
}

export async function create(db: TenantDb, data: NewTestimonial): Promise<Testimonial> {
  const [row] = await db.insert(testimonials).values(data).returning();
  return row!;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Partial<NewTestimonial>,
): Promise<Testimonial | undefined> {
  const [row] = await db.update(testimonials).set(data).where(eq(testimonials.id, id)).returning();
  return row;
}

export async function softDelete(db: TenantDb, id: string): Promise<Testimonial | undefined> {
  const [row] = await db
    .update(testimonials)
    .set({ active: false })
    .where(and(eq(testimonials.id, id), eq(testimonials.active, true)))
    .returning();
  return row;
}

export async function reorder(db: TenantDb, ids: string[]): Promise<void> {
  await db.transaction(async (tx) => {
    await Promise.all(
      ids.map((id, index) =>
        tx.update(testimonials).set({ sortOrder: index }).where(eq(testimonials.id, id)),
      ),
    );
  });
}
