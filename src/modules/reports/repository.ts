import { and, desc, eq, sql } from 'drizzle-orm';
import { dateRange } from '../../lib/date-range.js';
import type { TenantDb } from '../../db/index.js';
import {
  appointmentPayments,
  appointments,
  clients,
  employees,
  productSales,
  treatments,
} from '../../db/tenant/schema.js';

interface Range {
  from?: string;
  to?: string;
}

export function appointmentPaymentsPerDay(db: TenantDb, range: Range) {
  const dateDay = sql`${appointmentPayments.date}::date`;
  const conds = dateRange(appointmentPayments.date, range.from, range.to);
  const q = db
    .select({
      date: sql<string>`${dateDay}`,
      total: sql<string>`coalesce(sum(${appointmentPayments.amount}), 0)`,
    })
    .from(appointmentPayments);
  return (conds.length ? q.where(and(...conds)) : q).groupBy(dateDay);
}

export function salesPerDay(db: TenantDb, range: Range) {
  const dateDay = sql`${productSales.date}::date`;
  const conds = dateRange(productSales.date, range.from, range.to);
  const q = db
    .select({
      date: sql<string>`${dateDay}`,
      total: sql<string>`coalesce(sum(${productSales.unitPrice} * ${productSales.quantity}), 0)`,
    })
    .from(productSales);
  return (conds.length ? q.where(and(...conds)) : q).groupBy(dateDay);
}

export function treatmentRanking(db: TenantDb, range: Range) {
  const conds = [
    eq(appointments.attendance, 'present'),
    ...dateRange(appointments.datetime, range.from, range.to),
  ];
  return db
    .select({
      treatmentId: appointments.treatmentId,
      name: treatments.name,
      count: sql<number>`count(*)::int`,
      totalAmount: sql<string>`coalesce(sum(${appointments.price}), 0)`,
    })
    .from(appointments)
    .innerJoin(treatments, eq(treatments.id, appointments.treatmentId))
    .where(and(...conds))
    .groupBy(appointments.treatmentId, treatments.name)
    .orderBy(desc(sql`count(*)`));
}

export function employeeRanking(db: TenantDb, range: Range) {
  const conds = [
    eq(appointments.attendance, 'present'),
    ...dateRange(appointments.datetime, range.from, range.to),
  ];
  return db
    .select({
      employeeId: employees.id,
      firstName: employees.firstName,
      lastName: employees.lastName,
      count: sql<number>`count(*)::int`,
      totalAmount: sql<string>`coalesce(sum(${appointments.price}), 0)`,
    })
    .from(appointments)
    .innerJoin(employees, eq(employees.id, appointments.employeeId))
    .where(and(...conds))
    .groupBy(employees.id, employees.firstName, employees.lastName)
    .orderBy(desc(sql`count(*)`));
}

export function frequentClients(db: TenantDb, range: Range) {
  const conds = [
    eq(appointments.attendance, 'present'),
    ...dateRange(appointments.datetime, range.from, range.to),
  ];
  return db
    .select({
      clientId: appointments.clientId,
      firstName: clients.firstName,
      lastName: clients.lastName,
      visits: sql<number>`count(*)::int`,
    })
    .from(appointments)
    .innerJoin(clients, eq(clients.id, appointments.clientId))
    .where(and(...conds))
    .groupBy(appointments.clientId, clients.firstName, clients.lastName)
    .orderBy(desc(sql`count(*)`))
    .limit(10);
}

// Conteo de clientes con pagos pendientes (turnos + ventas) para el badge del
// sidebar: una query liviana en vez de descargar las dos listas completas.
// UNION dedup­lica: un cliente con turno y venta pendientes cuenta una vez;
// los registros sin cliente cuentan individualmente.
export async function pendingCounts(db: TenantDb): Promise<number> {
  const rows = await db.execute<{ count: number }>(sql`
    SELECT count(*)::int AS count FROM (
      SELECT DISTINCT coalesce(a.client_id::text, 'a-' || a.id::text) AS k
      FROM appointments a
      WHERE a.attendance = 'present'
        AND a.payment_status IN ('unpaid', 'partial')
        AND a.package_id IS NULL
        AND a.datetime >= now() - interval '12 months'
      UNION
      SELECT DISTINCT coalesce(s.client_id::text, 's-' || s.id::text) AS k
      FROM product_sales s
      WHERE s.payment_status IN ('pending', 'partial')
        AND s.date >= now() - interval '12 months'
    ) u
  `);
  return rows[0]?.count ?? 0;
}
