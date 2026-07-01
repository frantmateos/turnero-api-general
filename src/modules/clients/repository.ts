import { and, desc, eq, ilike, isNull, or } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import {
  appointments,
  clients,
  employees,
  products,
  productSales,
  treatments,
  type Client,
} from '../../db/tenant/schema.js';

type NewClient = typeof clients.$inferInsert;

export function search(db: TenantDb, q?: string): Promise<Client[]> {
  const base = db.select().from(clients);
  if (q && q.trim() !== '') {
    const term = `%${q.trim()}%`;
    return base
      .where(
        and(
          isNull(clients.deletedAt),
          or(ilike(clients.firstName, term), ilike(clients.lastName, term), ilike(clients.phone, term)),
        ),
      )
      .orderBy(clients.lastName, clients.firstName);
  }
  return base.where(isNull(clients.deletedAt)).orderBy(clients.lastName, clients.firstName);
}

export async function findById(db: TenantDb, id: string): Promise<Client | undefined> {
  const [row] = await db.select().from(clients).where(eq(clients.id, id)).limit(1);
  return row;
}

export async function create(db: TenantDb, data: NewClient): Promise<Client> {
  const [row] = await db.insert(clients).values(data).returning();
  return row!;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Partial<NewClient>,
): Promise<Client | undefined> {
  const [row] = await db
    .update(clients)
    .set(data)
    .where(and(eq(clients.id, id), isNull(clients.deletedAt)))
    .returning();
  return row;
}

export async function softDelete(db: TenantDb, id: string): Promise<Client | undefined> {
  const [row] = await db
    .update(clients)
    .set({ deletedAt: new Date() })
    .where(and(eq(clients.id, id), isNull(clients.deletedAt)))
    .returning();
  return row;
}

export function recentAppointments(db: TenantDb, clientId: string, limit: number) {
  return db
    .select({
      id: appointments.id,
      datetime: appointments.datetime,
      attendance: appointments.attendance,
      paymentStatus: appointments.paymentStatus,
      amountPaid: appointments.amountPaid,
      treatmentName: treatments.name,
      employeeName: employees.firstName,
      price: appointments.price,
    })
    .from(appointments)
    .leftJoin(treatments, eq(treatments.id, appointments.treatmentId))
    .leftJoin(employees, eq(employees.id, appointments.employeeId))
    .where(eq(appointments.clientId, clientId))
    .orderBy(desc(appointments.datetime))
    .limit(limit);
}

export function recentSales(db: TenantDb, clientId: string, limit: number) {
  return db
    .select({
      id: productSales.id,
      date: productSales.date,
      productName: products.name,
      quantity: productSales.quantity,
      unitPrice: productSales.unitPrice,
    })
    .from(productSales)
    .leftJoin(products, eq(products.id, productSales.productId))
    .where(eq(productSales.clientId, clientId))
    .orderBy(desc(productSales.date))
    .limit(limit);
}
