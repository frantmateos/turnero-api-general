import { toMoney } from '../../lib/money.js';
import { previousRange, resolveRange } from '../../lib/date-range.js';
import type { TenantDb } from '../../db/index.js';
import * as repo from './repository.js';
import type { PeriodStatsRow } from './repository.js';

interface Range {
  from?: string;
  to?: string;
}

// Sin rango, los reportes agregarían la historia completa del tenant (y
// /revenue devolvería una fila por día desde el alta): default últimos 90 días.
const REPORT_RANGE = { defaultDays: 90, maxDays: 366 } as const;

// Redondea a un decimal (para tasas en %).
const rate = (part: number, whole: number): number =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;

interface PeriodKpis {
  revenue: string;
  appointmentRevenue: string;
  salesRevenue: string;
  attended: number;
  noShows: number;
  scheduled: number;
  cancelled: number;
  avgTicket: string;
  noShowRate: number;
  cancellationRate: number;
  uniqueClients: number;
  newClients: number;
}

function toKpis(row: PeriodStatsRow): PeriodKpis {
  const attended = row.attended;
  const noShows = row.noShows;
  const attendedRevenue = Number(row.attendedRevenue);
  const appointmentRevenue = Number(row.apptRevenue);
  const salesRevenue = Number(row.salesRevenue);
  // Turnos "concluidos" = presentes + ausentes: base de la tasa de no-show.
  const concluded = attended + noShows;
  return {
    revenue: toMoney(appointmentRevenue + salesRevenue),
    appointmentRevenue: toMoney(appointmentRevenue),
    salesRevenue: toMoney(salesRevenue),
    attended,
    noShows,
    scheduled: row.scheduled,
    cancelled: row.cancelled,
    avgTicket: toMoney(attended > 0 ? attendedRevenue / attended : 0),
    noShowRate: rate(noShows, concluded),
    cancellationRate: rate(row.cancelled, row.scheduled + row.cancelled),
    uniqueClients: row.uniqueClients,
    newClients: row.newClients,
  };
}

// Resumen ejecutivo: KPIs del período actual y del anterior (para deltas), más
// desglose por método de pago, cobranza y efectividad de la seña.
export async function summary(db: TenantDb, rawRange: Range) {
  const range = resolveRange(rawRange, REPORT_RANGE);
  const prev = previousRange(range.from, range.to);

  const [current, previous, collectionRow, methods, deposit] = await Promise.all([
    repo.periodStats(db, range),
    repo.periodStats(db, prev),
    repo.collection(db, range),
    repo.paymentMethods(db, range),
    repo.depositEffectiveness(db, range),
  ]);

  const billed = Number(collectionRow.billed);
  const collected = Number(collectionRow.collected);

  return {
    range,
    current: toKpis(current),
    previous: toKpis(previous),
    collection: {
      billed: toMoney(billed),
      collected: toMoney(collected),
      pending: toMoney(Math.max(0, billed - collected)),
      rate: rate(collected, billed),
    },
    paymentMethods: methods.map((m) => ({ method: m.method, total: toMoney(Number(m.total)) })),
    deposit: {
      withDeposit: deposit.withDeposit,
      withDepositNoShowRate: rate(deposit.withDepositNoShows, deposit.withDeposit),
      withoutDeposit: deposit.withoutDeposit,
      withoutDepositNoShowRate: rate(deposit.withoutDepositNoShows, deposit.withoutDeposit),
    },
  };
}

// Serie diaria unificada: ingresos (base caja) + conteos de turnos (base
// datetime) + cancelaciones (base cancelled_at), alineados por día.
export async function timeseries(db: TenantDb, rawRange: Range) {
  const range = resolveRange(rawRange, REPORT_RANGE);
  const [apptPayments, salesRows, counts, cancels] = await Promise.all([
    repo.appointmentPaymentsPerDay(db, range),
    repo.salesPerDay(db, range),
    repo.appointmentCountsPerDay(db, range),
    repo.cancelsPerDay(db, range),
  ]);

  interface Day {
    appointments: number;
    sales: number;
    scheduled: number;
    present: number;
    absent: number;
    cancelled: number;
  }
  const perDay = new Map<string, Day>();
  const ensure = (date: string): Day => {
    const cur =
      perDay.get(date) ??
      { appointments: 0, sales: 0, scheduled: 0, present: 0, absent: 0, cancelled: 0 };
    perDay.set(date, cur);
    return cur;
  };
  for (const row of apptPayments) ensure(String(row.date)).appointments = Number(row.total);
  for (const row of salesRows) ensure(String(row.date)).sales = Number(row.total);
  for (const row of counts) {
    const d = ensure(String(row.date));
    d.scheduled = row.scheduled;
    d.present = row.present;
    d.absent = row.absent;
  }
  for (const row of cancels) ensure(String(row.date)).cancelled = row.cancelled;

  return [...perDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({
      date,
      revenueAppointments: toMoney(v.appointments),
      revenueSales: toMoney(v.sales),
      revenueTotal: toMoney(v.appointments + v.sales),
      scheduled: v.scheduled,
      present: v.present,
      absent: v.absent,
      cancelled: v.cancelled,
    }));
}

// Matriz de demanda día×hora para el heatmap.
export async function demand(db: TenantDb, rawRange: Range) {
  const range = resolveRange(rawRange, REPORT_RANGE);
  const rows = await repo.demandMatrix(db, range);
  return rows.map((r) => ({ dow: r.dow, hour: r.hour, count: r.count }));
}

// Retención: nuevos vs recurrentes por mes, tasa de reagendado y clientes en
// riesgo (atendidos sin turno futuro).
export async function retention(db: TenantDb, rawRange: Range) {
  const range = resolveRange(rawRange, REPORT_RANGE);
  const [newReturning, rebook, atRisk] = await Promise.all([
    repo.newVsReturning(db, range),
    repo.rebooking(db, range),
    repo.atRiskClients(db, range),
  ]);
  return {
    newVsReturning: newReturning.map((r) => ({
      month: r.month,
      newClients: r.newClients,
      returningClients: r.returningClients,
    })),
    rebooking: {
      attended: rebook.attended,
      rebooked: rebook.rebooked,
      rate: rate(rebook.rebooked, rebook.attended),
    },
    atRisk: atRisk.map((c) => ({
      clientId: c.clientId,
      firstName: c.firstName,
      lastName: c.lastName,
      lastVisit: c.lastVisit,
      visits: c.visits,
    })),
  };
}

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
