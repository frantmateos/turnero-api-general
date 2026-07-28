import type { FastifyBaseLogger } from 'fastify';
import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import { toMoney } from '../../lib/money.js';
import type { TenantDb } from '../../db/index.js';
import type { CashExpense, CashRegister } from '../../db/tenant/schema.js';
import * as repo from './repository.js';
import type {
  CloseCashRegisterBody,
  OpenCashRegisterBody,
  RecordExpenseBody,
} from './schema.js';

type ExpenseType = 'change' | 'expense';

interface Summary {
  totalCash: string;
  totalTransfer: string;
  totalDebit: string;
  totalCredit: string;
  totalMercadopago: string;
  totalGeneral: string;
  totalAppointments: string;
  totalSales: string;
  totalPackages: string;
  totalChange: string;
  totalExpenses: string;
  totalOutflow: string;
  pendingAppointments: number;
  pendingAppointmentsAmount: string;
  pendingSales: number;
  pendingSalesAmount: string;
  expectedCash: string;
  difference: string | null;
  packageSessionsUsed: number;
  completedAppointments: number;
}

interface Movement {
  id: string;
  type: 'appointment' | 'sale' | 'package' | 'outflow';
  time: Date;
  description: string;
  clientName: string | null;
  employeeName: string | null;
  amount: string;
  paymentMethod: string;
  appointmentId: string | null;
  saleId: string | null;
  quantity: number | null;
  trackStock: boolean | null;
  outflowType: ExpenseType | null;
}

function toMap(rows: { method: string; total: string }[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) map.set(row.method, Number(row.total));
  return map;
}

const get = (map: Map<string, number>, key: string): number => map.get(key) ?? 0;

async function computeSummary(
  db: TenantDb,
  date: string,
  openingBalance: number,
  closingBalance: number | null,
): Promise<Summary> {
  const [apptPayments, salePaymentsRows, pkgPayments, apptSummary, expenses, pendingSales] =
    await Promise.all([
      repo.appointmentPaymentsByMethod(db, date),
      repo.salePaymentsByMethod(db, date),
      repo.packagePaymentsByMethod(db, date),
      repo.appointmentSummaryForDay(db, date),
      repo.expenseSumByType(db, date),
      repo.pendingSalesCount(db, date),
    ]);

  const a = toMap(apptPayments);
  const s = toMap(salePaymentsRows);
  const p = toMap(pkgPayments);

  const totalCash = get(a, 'cash') + get(s, 'cash') + get(p, 'cash');
  const totalTransfer = get(a, 'transfer') + get(s, 'transfer') + get(p, 'transfer');
  const totalDebit = get(a, 'debit') + get(s, 'debit') + get(p, 'debit');
  const totalCredit = get(a, 'credit') + get(s, 'credit') + get(p, 'credit');
  const totalMercadopago =
    get(a, 'mercadopago') + get(s, 'mercadopago') + get(p, 'mercadopago');
  const totalGeneral = totalCash + totalTransfer + totalDebit + totalCredit + totalMercadopago;

  const totalAppointments = [...a.values()].reduce((acc, v) => acc + v, 0);
  const totalSalesAmt = [...s.values()].reduce((acc, v) => acc + v, 0);
  const totalPackages = [...p.values()].reduce((acc, v) => acc + v, 0);

  const e = new Map<string, number>();
  for (const row of expenses) e.set(row.type, Number(row.total));
  const totalChange = get(e, 'change');
  const totalExpenses = get(e, 'expense');
  const totalOutflow = totalChange + totalExpenses;

  const expectedCash = openingBalance + totalCash - totalOutflow;

  return {
    totalCash: toMoney(totalCash),
    totalTransfer: toMoney(totalTransfer),
    totalDebit: toMoney(totalDebit),
    totalCredit: toMoney(totalCredit),
    totalMercadopago: toMoney(totalMercadopago),
    totalGeneral: toMoney(totalGeneral),
    totalAppointments: toMoney(totalAppointments),
    totalSales: toMoney(totalSalesAmt),
    totalPackages: toMoney(totalPackages),
    totalChange: toMoney(totalChange),
    totalExpenses: toMoney(totalExpenses),
    totalOutflow: toMoney(totalOutflow),
    pendingAppointments: apptSummary.pendingCount,
    pendingAppointmentsAmount: toMoney(Number(apptSummary.pendingAmount)),
    pendingSales: pendingSales.count,
    pendingSalesAmount: toMoney(Number(pendingSales.amount)),
    expectedCash: toMoney(expectedCash),
    difference: closingBalance === null ? null : toMoney(expectedCash - closingBalance),
    packageSessionsUsed: apptSummary.packageSessions,
    completedAppointments: apptSummary.completed,
  };
}

function buildFeed(
  apptRows: Awaited<ReturnType<typeof repo.feedAppointments>>,
  saleRows: Awaited<ReturnType<typeof repo.feedSales>>,
  pkgRows: Awaited<ReturnType<typeof repo.feedPackages>>,
  expenseRows: Awaited<ReturnType<typeof repo.expensesByDate>>,
): Movement[] {
  const movements: Movement[] = [
    ...apptRows.map((r) => ({
      id: r.id,
      type: 'appointment' as const,
      time: r.time,
      description: r.description ?? 'Turno',
      clientName: r.clientName,
      employeeName: r.employeeName,
      amount: r.amount,
      paymentMethod: r.paymentMethod,
      appointmentId: r.appointmentId,
      saleId: null,
      quantity: null,
      trackStock: null,
      outflowType: null,
    })),
    ...saleRows.map((r) => ({
      id: r.id,
      type: 'sale' as const,
      time: r.time,
      description:
        r.quantity > 1 ? `${r.description ?? 'Producto'} × ${r.quantity}` : (r.description ?? 'Producto'),
      clientName: r.clientName,
      employeeName: null,
      amount: r.amount,
      paymentMethod: r.paymentMethod,
      appointmentId: null,
      saleId: r.saleId,
      quantity: r.quantity,
      trackStock: r.trackStock,
      outflowType: null,
    })),
    ...pkgRows.map((r) => ({
      id: r.id,
      type: 'package' as const,
      time: r.time,
      description: r.packageName ? `Paquete ${r.packageName}` : 'Paquete de sesiones',
      clientName: r.clientName,
      employeeName: null,
      amount: r.amount,
      paymentMethod: r.paymentMethod,
      appointmentId: null,
      saleId: null,
      quantity: null,
      trackStock: null,
      outflowType: null,
    })),
    ...expenseRows.map((r) => ({
      id: r.id,
      type: 'outflow' as const,
      time: r.createdAt,
      description: r.description,
      clientName: null,
      employeeName: null,
      amount: r.amount,
      paymentMethod: 'cash',
      appointmentId: null,
      saleId: null,
      quantity: null,
      trackStock: null,
      outflowType: r.type as ExpenseType,
    })),
  ];

  return movements.sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());
}

function toExpenseResponse(e: CashExpense) {
  return {
    id: e.id,
    type: e.type as ExpenseType,
    amount: toMoney(Number(e.amount)),
    description: e.description,
    createdAt: e.createdAt,
  };
}

// `unlocked` = el request puede ver los totales del día (ver lib/section-lock).
// Con el candado cerrado el estado viaja sin `summary`: el detalle operativo
// (movimientos, pendientes, egresos) sigue disponible para poder cobrar, pero
// los totales agregados no salen del backend.
async function buildState(
  db: TenantDb,
  cashRegister: CashRegister | undefined,
  unlocked: boolean,
) {
  if (!cashRegister) {
    return {
      open: false,
      cashRegister: null,
      summary: null,
      feed: [],
      pendingAppointments: [],
      pendingSales: [],
      expenses: [],
    };
  }

  const [summary, apptRows, saleRows, pkgRows, pendingAppts, pendingSalesRows, expenses] =
    await Promise.all([
      unlocked
        ? computeSummary(
            db,
            cashRegister.date,
            Number(cashRegister.openingBalance),
            cashRegister.closingBalance === null ? null : Number(cashRegister.closingBalance),
          )
        : null,
      repo.feedAppointments(db, cashRegister.date),
      repo.feedSales(db, cashRegister.date),
      repo.feedPackages(db, cashRegister.date),
      repo.pendingAppointmentsDetail(db, cashRegister.date),
      repo.pendingSalesDetail(db, cashRegister.date),
      repo.expensesByDate(db, cashRegister.date),
    ]);

  const feed = buildFeed(apptRows, saleRows, pkgRows, expenses);

  return {
    open: !cashRegister.closed,
    cashRegister,
    summary,
    feed,
    pendingAppointments: pendingAppts,
    pendingSales: pendingSalesRows.map((v) => ({
      id: v.id,
      date: v.date,
      total: toMoney(Number(v.total)),
      amountPaid: toMoney(Number(v.amountPaid)),
      pendingBalance: toMoney(Number(v.pendingBalance)),
      paymentStatus: v.paymentStatus,
      productName: v.productName,
      clientName: v.clientName,
    })),
    expenses: expenses.map((e) => ({
      id: e.id,
      type: e.type as ExpenseType,
      amount: toMoney(Number(e.amount)),
      description: e.description,
      createdAt: e.createdAt,
    })),
  };
}

// localDate: 'YYYY-MM-DD' sent by the client in their local timezone.
export async function todayStatus(db: TenantDb, localDate: string, unlocked: boolean) {
  return buildState(db, await repo.findByDate(db, localDate), unlocked);
}

export async function statusByDate(
  db: TenantDb,
  date: string,
  localDate: string,
  unlocked: boolean,
) {
  if (date > localDate)
    throw Errors.badRequest('No se puede consultar una fecha futura', 'FUTURE_DATE');
  return buildState(db, await repo.findByDate(db, date), unlocked);
}

export async function open(
  db: TenantDb,
  body: Static<typeof OpenCashRegisterBody>,
  userId: string,
  log: FastifyBaseLogger,
  unlocked: boolean,
) {
  const existing = await repo.findByDate(db, body.date!);
  if (existing) {
    const code = existing.closed ? 'CASH_REGISTER_CLOSED' : 'CASH_REGISTER_ALREADY_OPEN';
    throw Errors.conflict('Ya existe una caja para hoy', code);
  }
  const cashRegister = await repo.create(db, {
    date: body.date!,
    openingBalance: toMoney(body.openingBalance),
    openingNotes: body.openingNotes ?? null,
    openedById: userId,
  });
  log.info({ cashRegisterId: cashRegister.id, date: body.date }, 'Caja abierta');
  return buildState(db, cashRegister, unlocked);
}

export async function close(
  db: TenantDb,
  body: Static<typeof CloseCashRegisterBody>,
  userId: string,
  log: FastifyBaseLogger,
  unlocked: boolean,
) {
  const cashRegister = await repo.findByDate(db, body.date!);
  if (!cashRegister)
    throw Errors.conflict('No hay caja abierta para hoy', 'CASH_REGISTER_NOT_OPEN');
  if (cashRegister.closed)
    throw Errors.conflict('La caja de hoy ya fue cerrada', 'CASH_REGISTER_CLOSED');

  const closed = await repo.close(db, cashRegister.id, {
    closingBalance: toMoney(body.closingBalance),
    closingNotes: body.closingNotes ?? null,
    closedById: userId,
  });
  log.info({ cashRegisterId: cashRegister.id, date: body.date }, 'Caja cerrada');
  return buildState(db, closed!, unlocked);
}

export async function reopenToday(
  db: TenantDb,
  localDate: string,
  userId: string,
  role: string,
  log: FastifyBaseLogger,
  unlocked: boolean,
) {
  if (role !== 'owner' && role !== 'admin') {
    throw Errors.forbidden('Solo owner o admin pueden reabrir la caja', 'INSUFFICIENT_ROLE');
  }
  const cashRegister = await repo.findByDate(db, localDate);
  if (!cashRegister)
    throw Errors.conflict('No hay caja para hoy', 'CASH_REGISTER_NOT_OPEN');
  if (!cashRegister.closed)
    throw Errors.conflict('La caja de hoy no está cerrada', 'CASH_REGISTER_NOT_CLOSED');

  const mark = `[Reabierta por ${userId}]`;
  const note = `${cashRegister.closingNotes ? `${cashRegister.closingNotes}\n` : ''}${mark}`;
  const reopened = await repo.reopen(db, cashRegister.id, note);
  log.info({ cashRegisterId: cashRegister.id, date: localDate }, 'Caja reabierta');
  return buildState(db, reopened!, unlocked);
}

export interface HistoryDayResult {
  date: string;
  closed: boolean;
  totalGeneral: string;
  pendingAppointments: number;
}

export async function history(db: TenantDb, month?: string): Promise<HistoryDayResult[]> {
  const m = month ?? new Date().toISOString().slice(0, 7); // month fallback is fine — YYYY-MM has no TZ issue
  const [registers, apptPayments, salePaymentsRows, pending] = await Promise.all([
    repo.cashRegistersForMonth(db, m),
    repo.appointmentPaymentsPerDayMonth(db, m),
    repo.salePaymentsPerDayMonth(db, m),
    repo.pendingAppointmentsPerDayMonth(db, m),
  ]);

  const closedByDate = new Map(registers.map((c) => [String(c.date), c.closed]));
  const totalByDate = new Map<string, number>();
  for (const r of apptPayments) totalByDate.set(String(r.date), Number(r.total));
  for (const r of salePaymentsRows) {
    totalByDate.set(String(r.date), (totalByDate.get(String(r.date)) ?? 0) + Number(r.total));
  }
  const pendingByDate = new Map(pending.map((r) => [String(r.date), r.count]));

  const dates = new Set<string>([
    ...closedByDate.keys(),
    ...totalByDate.keys(),
    ...pendingByDate.keys(),
  ]);

  return [...dates].sort().map((date) => ({
    date,
    closed: closedByDate.get(date) ?? false,
    totalGeneral: toMoney(totalByDate.get(date) ?? 0),
    pendingAppointments: pendingByDate.get(date) ?? 0,
  }));
}

// localDate: 'YYYY-MM-DD' sent by the client — used by appointments and sales to validate the register is open.
export async function ensureCashRegisterOpenToday(db: TenantDb, localDate: string): Promise<CashRegister> {
  const cashRegister = await repo.findByDate(db, localDate);
  if (!cashRegister || cashRegister.closed) {
    throw Errors.conflict('La caja del día no está abierta', 'CASH_REGISTER_CLOSED');
  }
  return cashRegister;
}

export async function recordExpense(
  db: TenantDb,
  body: Static<typeof RecordExpenseBody>,
  userId: string,
  log: FastifyBaseLogger,
) {
  const cashRegister = await repo.findToday(db);
  if (!cashRegister)
    throw Errors.notFound('No hay caja abierta para hoy', 'CASH_REGISTER_NOT_OPEN');
  if (cashRegister.closed)
    throw Errors.conflict('La caja de hoy ya fue cerrada', 'CASH_REGISTER_CLOSED');

  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw Errors.badRequest('El monto debe ser mayor a 0', 'INVALID_AMOUNT');
  }
  const description = body.description.trim();
  if (description.length < 3) {
    throw Errors.badRequest('La descripción es obligatoria', 'DESCRIPTION_REQUIRED');
  }

  const expense = await repo.createExpense(db, {
    cashRegisterId: cashRegister.id,
    type: body.type,
    amount: toMoney(amount),
    description,
    recordedById: userId,
  });
  log.info(
    { cashRegisterId: cashRegister.id, expenseId: expense.id, type: body.type, amount },
    'Egreso de caja registrado',
  );
  return toExpenseResponse(expense);
}

export async function listExpenses(db: TenantDb, date: string) {
  const d = date;
  const rows = await repo.expensesByDate(db, d);
  return rows.map((r) => ({
    id: r.id,
    type: r.type as ExpenseType,
    amount: toMoney(Number(r.amount)),
    description: r.description,
    createdAt: r.createdAt,
  }));
}

export async function deleteExpense(db: TenantDb, id: string, role: string) {
  if (role !== 'owner' && role !== 'admin') {
    throw Errors.forbidden('Solo owner o admin pueden eliminar egresos', 'INSUFFICIENT_ROLE');
  }
  const [expense, cashRegister] = await Promise.all([
    repo.findExpenseById(db, id),
    repo.findToday(db),
  ]);
  if (!expense) throw Errors.notFound('Egreso no encontrado', 'EXPENSE_NOT_FOUND');

  if (!cashRegister || cashRegister.id !== expense.cashRegisterId) {
    throw Errors.conflict('El egreso no pertenece a la caja de hoy', 'CASH_REGISTER_NOT_OPEN');
  }
  if (cashRegister.closed)
    throw Errors.conflict('La caja de hoy ya fue cerrada', 'CASH_REGISTER_CLOSED');

  await repo.deleteExpense(db, id);
}
