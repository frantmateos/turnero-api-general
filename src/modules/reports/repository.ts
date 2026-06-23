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
    .groupBy(appointments.employeeId, employees.firstName, employees.lastName)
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
