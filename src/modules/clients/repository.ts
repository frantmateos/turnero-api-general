import { and, desc, eq, ilike, isNull, or, sql, type SQL } from 'drizzle-orm';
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

export interface ClientPage {
  items: Client[];
  total: number;
}

export async function search(
  db: TenantDb,
  q: string | undefined,
  limit: number,
  offset: number,
): Promise<ClientPage> {
  const conds: SQL[] = [isNull(clients.deletedAt)];
  if (q && q.trim() !== '') {
    const term = `%${q.trim()}%`;
    conds.push(
      or(ilike(clients.firstName, term), ilike(clients.lastName, term), ilike(clients.phone, term))!,
    );
  }
  const where = and(...conds);

  const [items, [countRow]] = await Promise.all([
    db
      .select()
      .from(clients)
      .where(where)
      .orderBy(clients.lastName, clients.firstName)
      .limit(limit)
      .offset(offset),
    db.select({ count: sql<number>`count(*)::int` }).from(clients).where(where),
  ]);
  return { items, total: countRow?.count ?? 0 };
}

// Total de clientes + clientes cuya última visita es anterior a la fecha de
// corte, agregado en SQL (una query en vez de bajar 24 meses de turnos).
export async function inactiveStats(db: TenantDb, inactiveSince: string) {
  const [totalRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(clients)
    .where(isNull(clients.deletedAt));

  const lastVisit = sql<string>`max(${appointments.datetime})`;
  const inactive = await db
    .select({
      id: clients.id,
      firstName: clients.firstName,
      lastName: clients.lastName,
      phone: clients.phone,
      lastVisit,
    })
    .from(clients)
    .innerJoin(appointments, eq(appointments.clientId, clients.id))
    .where(and(isNull(clients.deletedAt), sql`${appointments.datetime} <= now()`))
    .groupBy(clients.id, clients.firstName, clients.lastName, clients.phone)
    .having(sql`${lastVisit} < ${inactiveSince}::date`)
    .orderBy(lastVisit);

  return { totalClients: totalRow?.count ?? 0, inactive };
}

// Deuda total del cliente: turnos presentes impagos (fuera de paquete) más
// ventas pendientes, sumados en SQL.
export async function pendingBalance(db: TenantDb, clientId: string): Promise<string> {
  const [row] = await db.execute<{ total: string }>(sql`
    SELECT (
      coalesce((
        SELECT sum(GREATEST(0, a.price - a.amount_paid))
        FROM appointments a
        WHERE a.client_id = ${clientId}
          AND a.attendance = 'present'
          AND a.payment_status IN ('unpaid', 'partial')
          AND a.package_id IS NULL
      ), 0)
      +
      coalesce((
        SELECT sum(GREATEST(0, s.unit_price * s.quantity - s.amount_paid))
        FROM product_sales s
        WHERE s.client_id = ${clientId}
          AND s.payment_status IN ('pending', 'partial')
      ), 0)
    )::text AS total
  `);
  return row?.total ?? '0';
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
