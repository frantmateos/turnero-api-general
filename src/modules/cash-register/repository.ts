import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { dayRange, monthRange } from '../../lib/date-range.js';
import type { TenantDb } from '../../db/index.js';
import {
  appointmentPayments,
  appointments,
  cashExpenses,
  cashRegisters,
  clients,
  employees,
  packagePayments,
  packages,
  productSales,
  products,
  salePayments,
  treatments,
  type CashExpense,
  type CashRegister,
} from '../../db/tenant/schema.js';

type NewCashRegister = typeof cashRegisters.$inferInsert;
type NewExpense = typeof cashExpenses.$inferInsert;

export async function findByDate(db: TenantDb, date: string): Promise<CashRegister | undefined> {
  const [row] = await db
    .select()
    .from(cashRegisters)
    .where(eq(cashRegisters.date, date))
    .limit(1);
  return row;
}

export async function findToday(db: TenantDb): Promise<CashRegister | undefined> {
  const [row] = await db
    .select()
    .from(cashRegisters)
    .where(eq(cashRegisters.date, sql`CURRENT_DATE`))
    .limit(1);
  return row;
}

export async function create(db: TenantDb, data: NewCashRegister): Promise<CashRegister> {
  const [row] = await db.insert(cashRegisters).values(data).returning();
  return row!;
}

export async function close(
  db: TenantDb,
  id: string,
  fields: { closingBalance: string; closingNotes: string | null; closedById: string | null },
): Promise<CashRegister | undefined> {
  const [row] = await db
    .update(cashRegisters)
    .set({ ...fields, closed: true })
    .where(eq(cashRegisters.id, id))
    .returning();
  return row;
}

export async function reopen(
  db: TenantDb,
  id: string,
  closingNotes: string | null,
): Promise<CashRegister | undefined> {
  const [row] = await db
    .update(cashRegisters)
    .set({ closed: false, closingBalance: null, closedById: null, closingNotes })
    .where(eq(cashRegisters.id, id))
    .returning();
  return row;
}

export function appointmentPaymentsByMethod(db: TenantDb, date: string) {
  return db
    .select({
      method: appointmentPayments.method,
      total: sql<string>`coalesce(sum(${appointmentPayments.amount}), 0)`,
    })
    .from(appointmentPayments)
    .where(and(...dayRange(appointmentPayments.date, date)))
    .groupBy(appointmentPayments.method);
}

export function salePaymentsByMethod(db: TenantDb, date: string) {
  return db
    .select({
      method: salePayments.method,
      total: sql<string>`coalesce(sum(${salePayments.amount}), 0)`,
    })
    .from(salePayments)
    .where(and(...dayRange(salePayments.date, date)))
    .groupBy(salePayments.method);
}

export function packagePaymentsByMethod(db: TenantDb, date: string) {
  return db
    .select({
      method: packagePayments.method,
      total: sql<string>`coalesce(sum(${packagePayments.amount}), 0)`,
    })
    .from(packagePayments)
    .where(and(...dayRange(packagePayments.date, date)))
    .groupBy(packagePayments.method);
}

export async function pendingSalesCount(
  db: TenantDb,
  date: string,
): Promise<{ count: number; amount: string }> {
  const [row] = await db
    .select({
      count: sql<number>`count(*)::int`,
      amount: sql<string>`coalesce(sum(GREATEST(0, ${productSales.unitPrice} * ${productSales.quantity} - ${productSales.amountPaid})), 0)`,
    })
    .from(productSales)
    .where(
      and(
        inArray(productSales.paymentStatus, ['pending', 'partial']),
        ...dayRange(productSales.date, date),
      ),
    );
  return row ?? { count: 0, amount: '0' };
}

export async function appointmentSummaryForDay(
  db: TenantDb,
  date: string,
): Promise<{
  completed: number;
  packageSessions: number;
  pendingCount: number;
  pendingAmount: string;
}> {
  const present = sql`${appointments.attendance} = 'present'`;
  // Exclude package-linked appointments: payment is tracked on the package, not the appointment
  const pending = sql`${appointments.attendance} = 'present' AND ${appointments.paymentStatus} IN ('unpaid', 'partial') AND ${appointments.packageId} IS NULL`;
  const [row] = await db
    .select({
      completed: sql<number>`count(*) FILTER (WHERE ${present})::int`,
      packageSessions: sql<number>`count(*) FILTER (WHERE ${present} AND ${appointments.packageId} IS NOT NULL)::int`,
      pendingCount: sql<number>`count(*) FILTER (WHERE ${pending})::int`,
      pendingAmount: sql<string>`coalesce(sum(${appointments.price} - ${appointments.amountPaid}) FILTER (WHERE ${pending}), 0)::text`,
    })
    .from(appointments)
    .where(and(...dayRange(appointments.datetime, date)));
  return row ?? { completed: 0, packageSessions: 0, pendingCount: 0, pendingAmount: '0' };
}

export function pendingAppointmentsDetail(db: TenantDb, date: string) {
  return db
    .select({
      id: appointments.id,
      datetime: appointments.datetime,
      price: appointments.price,
      amountPaid: appointments.amountPaid,
      pendingBalance: sql<string>`GREATEST(0, ${appointments.price} - ${appointments.amountPaid})::text`,
      clientName: clients.firstName,
      treatmentName: treatments.name,
      employeeName: employees.firstName,
    })
    .from(appointments)
    .leftJoin(clients, eq(clients.id, appointments.clientId))
    .leftJoin(treatments, eq(treatments.id, appointments.treatmentId))
    .leftJoin(employees, eq(employees.id, appointments.employeeId))
    .where(
      and(
        eq(appointments.attendance, 'present'),
        inArray(appointments.paymentStatus, ['unpaid', 'partial']),
        isNull(appointments.packageId),
        ...dayRange(appointments.datetime, date),
      ),
    )
    .orderBy(asc(appointments.datetime));
}

export function pendingSalesDetail(db: TenantDb, date: string) {
  return db
    .select({
      id: productSales.id,
      date: productSales.date,
      total: sql<string>`(${productSales.unitPrice} * ${productSales.quantity})::text`,
      amountPaid: productSales.amountPaid,
      pendingBalance: sql<string>`GREATEST(0, ${productSales.unitPrice} * ${productSales.quantity} - ${productSales.amountPaid})::text`,
      paymentStatus: productSales.paymentStatus,
      productName: products.name,
      clientName: clients.firstName,
    })
    .from(productSales)
    .leftJoin(products, eq(products.id, productSales.productId))
    .leftJoin(clients, eq(clients.id, productSales.clientId))
    .where(
      and(
        inArray(productSales.paymentStatus, ['pending', 'partial']),
        ...dayRange(productSales.date, date),
      ),
    )
    .orderBy(asc(productSales.date));
}

export function feedAppointments(db: TenantDb, date: string) {
  return db
    .select({
      id: appointmentPayments.id,
      time: appointmentPayments.date,
      description: treatments.name,
      clientName: clients.firstName,
      employeeName: employees.firstName,
      amount: appointmentPayments.amount,
      paymentMethod: appointmentPayments.method,
      appointmentId: appointments.id,
    })
    .from(appointmentPayments)
    .innerJoin(appointments, eq(appointments.id, appointmentPayments.appointmentId))
    .leftJoin(clients, eq(clients.id, appointments.clientId))
    .leftJoin(treatments, eq(treatments.id, appointments.treatmentId))
    .leftJoin(employees, eq(employees.id, appointments.employeeId))
    .where(and(...dayRange(appointmentPayments.date, date)));
}

export function feedSales(db: TenantDb, date: string) {
  return db
    .select({
      id: salePayments.id,
      time: salePayments.date,
      description: products.name,
      clientName: clients.firstName,
      amount: salePayments.amount,
      paymentMethod: salePayments.method,
      quantity: productSales.quantity,
      saleId: productSales.id,
      trackStock: products.trackStock,
    })
    .from(salePayments)
    .innerJoin(productSales, eq(productSales.id, salePayments.saleId))
    .leftJoin(products, eq(products.id, productSales.productId))
    .leftJoin(clients, eq(clients.id, productSales.clientId))
    .where(and(...dayRange(salePayments.date, date)));
}

export function feedPackages(db: TenantDb, date: string) {
  return db
    .select({
      id: packagePayments.id,
      time: packagePayments.date,
      packageName: packages.name,
      clientName: clients.firstName,
      amount: packagePayments.amount,
      paymentMethod: packagePayments.method,
    })
    .from(packagePayments)
    .innerJoin(packages, eq(packages.id, packagePayments.packageId))
    .leftJoin(clients, eq(clients.id, packages.clientId))
    .where(and(...dayRange(packagePayments.date, date)));
}

export function expenseSumByType(db: TenantDb, date: string) {
  return db
    .select({
      type: cashExpenses.type,
      total: sql<string>`coalesce(sum(${cashExpenses.amount}), 0)`,
    })
    .from(cashExpenses)
    .innerJoin(cashRegisters, eq(cashRegisters.id, cashExpenses.cashRegisterId))
    .where(eq(cashRegisters.date, date))
    .groupBy(cashExpenses.type);
}

export function expensesByDate(db: TenantDb, date: string) {
  return db
    .select({
      id: cashExpenses.id,
      type: cashExpenses.type,
      amount: cashExpenses.amount,
      description: cashExpenses.description,
      createdAt: cashExpenses.createdAt,
    })
    .from(cashExpenses)
    .innerJoin(cashRegisters, eq(cashRegisters.id, cashExpenses.cashRegisterId))
    .where(eq(cashRegisters.date, date))
    .orderBy(desc(cashExpenses.createdAt));
}

export async function createExpense(db: TenantDb, data: NewExpense): Promise<CashExpense> {
  const [row] = await db.insert(cashExpenses).values(data).returning();
  return row!;
}

export async function findExpenseById(db: TenantDb, id: string): Promise<CashExpense | undefined> {
  const [row] = await db.select().from(cashExpenses).where(eq(cashExpenses.id, id)).limit(1);
  return row;
}

export async function deleteExpense(db: TenantDb, id: string): Promise<void> {
  await db.delete(cashExpenses).where(eq(cashExpenses.id, id));
}

export function cashRegistersForMonth(db: TenantDb, month: string) {
  return db
    .select({ date: cashRegisters.date, closed: cashRegisters.closed })
    .from(cashRegisters)
    .where(and(...monthRange(cashRegisters.date, month)));
}

export function appointmentPaymentsPerDayMonth(db: TenantDb, month: string) {
  const dateDay = sql<string>`${appointmentPayments.date}::date`;
  return db
    .select({
      date: dateDay,
      total: sql<string>`coalesce(sum(${appointmentPayments.amount}), 0)`,
    })
    .from(appointmentPayments)
    .where(and(...monthRange(appointmentPayments.date, month)))
    .groupBy(dateDay);
}

export function salePaymentsPerDayMonth(db: TenantDb, month: string) {
  const dateDay = sql<string>`${salePayments.date}::date`;
  return db
    .select({
      date: dateDay,
      total: sql<string>`coalesce(sum(${salePayments.amount}), 0)`,
    })
    .from(salePayments)
    .where(and(...monthRange(salePayments.date, month)))
    .groupBy(dateDay);
}

export function pendingAppointmentsPerDayMonth(db: TenantDb, month: string) {
  const dateDay = sql<string>`${appointments.datetime}::date`;
  return db
    .select({ date: dateDay, count: sql<number>`count(*)::int` })
    .from(appointments)
    .where(
      and(
        eq(appointments.attendance, 'present'),
        inArray(appointments.paymentStatus, ['unpaid', 'partial']),
        ...monthRange(appointments.datetime, month),
      ),
    )
    .groupBy(dateDay);
}
