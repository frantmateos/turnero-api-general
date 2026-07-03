import { toMoney } from '../../lib/money.js';
import { resolveRange } from '../../lib/date-range.js';
import type { TenantDb } from '../../db/index.js';
import * as repo from './repository.js';

interface Range {
  from?: string;
  to?: string;
}

// Sin rango, los reportes agregarían la historia completa del tenant (y
// /revenue devolvería una fila por día desde el alta): default últimos 90 días.
const REPORT_RANGE = { defaultDays: 90, maxDays: 366 } as const;

export async function revenue(db: TenantDb, rawRange: Range) {
  const range = resolveRange(rawRange, REPORT_RANGE);
  const [apptPayments, salesRows] = await Promise.all([
    repo.appointmentPaymentsPerDay(db, range),
    repo.salesPerDay(db, range),
  ]);

  const perDay = new Map<string, { appointments: number; sales: number }>();
  const ensure = (date: string) => {
    const cur = perDay.get(date) ?? { appointments: 0, sales: 0 };
    perDay.set(date, cur);
    return cur;
  };
  for (const row of apptPayments) ensure(String(row.date)).appointments = Number(row.total);
  for (const row of salesRows) ensure(String(row.date)).sales = Number(row.total);

  return [...perDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({
      date,
      totalAppointments: toMoney(v.appointments),
      totalSales: toMoney(v.sales),
      totalGeneral: toMoney(v.appointments + v.sales),
    }));
}

export async function treatmentRanking(db: TenantDb, rawRange: Range) {
  const rows = await repo.treatmentRanking(db, resolveRange(rawRange, REPORT_RANGE));
  return rows.map((r) => ({ ...r, totalAmount: toMoney(Number(r.totalAmount)) }));
}

export async function employeeRanking(db: TenantDb, rawRange: Range) {
  const rows = await repo.employeeRanking(db, resolveRange(rawRange, REPORT_RANGE));
  return rows.map((r) => ({ ...r, totalAmount: toMoney(Number(r.totalAmount)) }));
}

export async function frequentClients(db: TenantDb, rawRange: Range) {
  const rows = await repo.frequentClients(db, resolveRange(rawRange, REPORT_RANGE));
  return rows.map((r) => ({ ...r, clientId: r.clientId ?? '' }));
}

export async function pendingCounts(db: TenantDb) {
  return { pendingClients: await repo.pendingCounts(db) };
}
