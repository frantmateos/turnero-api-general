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

// Todas las agregaciones temporales que dependen de la hora local (día, hora,
// mes) se calculan en la zona del negocio, no en UTC, para no partir turnos de
// la noche al día equivocado.
const TZ = 'America/Argentina/Buenos_Aires';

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
  const conds = dateRange(appointments.datetime, range.from, range.to);
  return db
    .select({
      employeeId: employees.id,
      firstName: employees.firstName,
      lastName: employees.lastName,
      // count = turnos atendidos; noShows = ausencias, para el mismo profesional.
      count: sql<number>`count(*) filter (where ${appointments.attendance} = 'present')::int`,
      noShows: sql<number>`count(*) filter (where ${appointments.attendance} = 'absent')::int`,
      totalAmount: sql<string>`coalesce(sum(${appointments.price}) filter (where ${appointments.attendance} = 'present'), 0)`,
    })
    .from(appointments)
    .innerJoin(employees, eq(employees.id, appointments.employeeId))
    .where(conds.length ? and(...conds) : undefined)
    .groupBy(employees.id, employees.firstName, employees.lastName)
    .orderBy(desc(sql`count(*) filter (where ${appointments.attendance} = 'present')`));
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

// Rango ya resuelto (from/to obligatorios) para las agregaciones nuevas.
interface ResolvedRange {
  from: string;
  to: string;
}

// ---- KPIs de un período (una fila) ----
// Ingresos en base caja (fecha de pago); conteos de turnos en base a datetime.
// avgTicket sale de sum(price) de los presentes para no mezclar bases.
// type (no interface): db.execute<T> exige que T satisfaga un index signature,
// que los interfaces con nombre no cumplen pero los type alias sí.
export type PeriodStatsRow = {
  attended: number;
  noShows: number;
  scheduled: number;
  cancelled: number;
  apptRevenue: string;
  salesRevenue: string;
  attendedRevenue: string;
  uniqueClients: number;
  newClients: number;
};

export async function periodStats(db: TenantDb, r: ResolvedRange): Promise<PeriodStatsRow> {
  const rows = await db.execute<PeriodStatsRow>(sql`
    WITH appt AS (
      SELECT
        count(*) FILTER (WHERE attendance = 'present')::int AS attended,
        count(*) FILTER (WHERE attendance = 'absent')::int AS "noShows",
        count(*) FILTER (WHERE cancelled_at IS NULL)::int AS scheduled,
        coalesce(sum(price) FILTER (WHERE attendance = 'present'), 0)::text AS "attendedRevenue"
      FROM appointments
      WHERE datetime >= ${r.from}::date AND datetime < ${r.to}::date + 1
    ),
    cancels AS (
      SELECT count(*)::int AS cancelled FROM appointments
      WHERE cancelled_at >= ${r.from}::date AND cancelled_at < ${r.to}::date + 1
    ),
    pay AS (
      SELECT coalesce(sum(amount), 0)::text AS "apptRevenue" FROM appointment_payments
      WHERE date >= ${r.from}::date AND date < ${r.to}::date + 1
    ),
    sales AS (
      SELECT coalesce(sum(unit_price * quantity), 0)::text AS "salesRevenue" FROM product_sales
      WHERE date >= ${r.from}::date AND date < ${r.to}::date + 1
    ),
    uniq AS (
      SELECT count(DISTINCT client_id)::int AS "uniqueClients" FROM appointments
      WHERE attendance = 'present' AND client_id IS NOT NULL
        AND datetime >= ${r.from}::date AND datetime < ${r.to}::date + 1
    ),
    newc AS (
      SELECT count(*)::int AS "newClients" FROM (
        SELECT client_id, min(datetime) AS first_dt FROM appointments
        WHERE client_id IS NOT NULL GROUP BY client_id
      ) t
      WHERE first_dt >= ${r.from}::date AND first_dt < ${r.to}::date + 1
    )
    SELECT appt.attended, appt."noShows", appt.scheduled, cancels.cancelled,
           pay."apptRevenue", sales."salesRevenue", appt."attendedRevenue",
           uniq."uniqueClients", newc."newClients"
    FROM appt, cancels, pay, sales, uniq, newc
  `);
  return rows[0]!;
}

// Cobros de turnos atendidos en el período (base a datetime): facturado vs
// cobrado, para la tasa de cobranza.
export async function collection(
  db: TenantDb,
  r: ResolvedRange,
): Promise<{ billed: string; collected: string }> {
  const rows = await db.execute<{ billed: string; collected: string }>(sql`
    SELECT
      coalesce(sum(price), 0)::text AS billed,
      coalesce(sum(amount_paid), 0)::text AS collected
    FROM appointments
    WHERE attendance = 'present'
      AND datetime >= ${r.from}::date AND datetime < ${r.to}::date + 1
  `);
  return rows[0]!;
}

// Ingresos por método de pago (turnos + ventas), base caja.
export function paymentMethods(db: TenantDb, r: ResolvedRange) {
  return db.execute<{ method: string; total: string }>(sql`
    SELECT method, sum(amount)::text AS total FROM (
      SELECT method, amount FROM appointment_payments
      WHERE date >= ${r.from}::date AND date < ${r.to}::date + 1
      UNION ALL
      SELECT coalesce(payment_method, 'unknown') AS method, amount_paid AS amount
      FROM product_sales
      WHERE date >= ${r.from}::date AND date < ${r.to}::date + 1 AND amount_paid > 0
    ) p
    GROUP BY method
    ORDER BY sum(amount) DESC
  `);
}

// Efectividad de la seña: no-show de turnos concluidos con seña pagada vs sin
// seña. Solo turnos ya transcurridos (present/absent) del período.
export async function depositEffectiveness(
  db: TenantDb,
  r: ResolvedRange,
): Promise<{
  withDeposit: number;
  withDepositNoShows: number;
  withoutDeposit: number;
  withoutDepositNoShows: number;
}> {
  const rows = await db.execute<{
    withDeposit: number;
    withDepositNoShows: number;
    withoutDeposit: number;
    withoutDepositNoShows: number;
  }>(sql`
    SELECT
      count(*) FILTER (WHERE deposit_status = 'paid')::int AS "withDeposit",
      count(*) FILTER (WHERE deposit_status = 'paid' AND attendance = 'absent')::int AS "withDepositNoShows",
      count(*) FILTER (WHERE deposit_status <> 'paid')::int AS "withoutDeposit",
      count(*) FILTER (WHERE deposit_status <> 'paid' AND attendance = 'absent')::int AS "withoutDepositNoShows"
    FROM appointments
    WHERE attendance IN ('present', 'absent')
      AND datetime >= ${r.from}::date AND datetime < ${r.to}::date + 1
  `);
  return rows[0]!;
}

// Conteos de turnos por día (base a datetime, zona local): agendados no
// cancelados, presentes y ausentes.
export function appointmentCountsPerDay(db: TenantDb, r: ResolvedRange) {
  return db.execute<{ date: string; scheduled: number; present: number; absent: number }>(sql`
    SELECT
      (datetime AT TIME ZONE ${TZ})::date::text AS date,
      count(*) FILTER (WHERE cancelled_at IS NULL)::int AS scheduled,
      count(*) FILTER (WHERE attendance = 'present')::int AS present,
      count(*) FILTER (WHERE attendance = 'absent')::int AS absent
    FROM appointments
    WHERE datetime >= ${r.from}::date AND datetime < ${r.to}::date + 1
    GROUP BY 1
  `);
}

// Cancelaciones por día (base a cancelled_at).
export function cancelsPerDay(db: TenantDb, r: ResolvedRange) {
  return db.execute<{ date: string; cancelled: number }>(sql`
    SELECT
      (cancelled_at AT TIME ZONE ${TZ})::date::text AS date,
      count(*)::int AS cancelled
    FROM appointments
    WHERE cancelled_at >= ${r.from}::date AND cancelled_at < ${r.to}::date + 1
    GROUP BY 1
  `);
}

// Matriz de demanda día-de-semana × hora (base a datetime, zona local).
// dow: 0 = domingo … 6 = sábado.
export function demandMatrix(db: TenantDb, r: ResolvedRange) {
  return db.execute<{ dow: number; hour: number; count: number }>(sql`
    SELECT
      extract(dow FROM datetime AT TIME ZONE ${TZ})::int AS dow,
      extract(hour FROM datetime AT TIME ZONE ${TZ})::int AS hour,
      count(*)::int AS count
    FROM appointments
    WHERE cancelled_at IS NULL
      AND datetime >= ${r.from}::date AND datetime < ${r.to}::date + 1
    GROUP BY 1, 2
  `);
}

// Clientes nuevos vs recurrentes por mes (base a turnos presentes). Nuevo = su
// primer turno de la historia cae en ese mes.
export function newVsReturning(db: TenantDb, r: ResolvedRange) {
  return db.execute<{ month: string; newClients: number; returningClients: number }>(sql`
    WITH firsts AS (
      SELECT client_id, min(datetime) AS first_dt FROM appointments
      WHERE client_id IS NOT NULL GROUP BY client_id
    ),
    visits AS (
      SELECT DISTINCT
        to_char(a.datetime AT TIME ZONE ${TZ}, 'YYYY-MM') AS month,
        a.client_id,
        to_char(f.first_dt AT TIME ZONE ${TZ}, 'YYYY-MM') AS first_month
      FROM appointments a
      JOIN firsts f ON f.client_id = a.client_id
      WHERE a.attendance = 'present' AND a.client_id IS NOT NULL
        AND a.datetime >= ${r.from}::date AND a.datetime < ${r.to}::date + 1
    )
    SELECT month,
      count(*) FILTER (WHERE first_month = month)::int AS "newClients",
      count(*) FILTER (WHERE first_month <> month)::int AS "returningClients"
    FROM visits
    GROUP BY month
    ORDER BY month
  `);
}

// Tasa de reagendado: de los clientes atendidos en el período, cuántos tienen un
// turno futuro (no cancelado) agendado.
export async function rebooking(
  db: TenantDb,
  r: ResolvedRange,
): Promise<{ attended: number; rebooked: number }> {
  const rows = await db.execute<{ attended: number; rebooked: number }>(sql`
    WITH attended AS (
      SELECT DISTINCT client_id FROM appointments
      WHERE attendance = 'present' AND client_id IS NOT NULL
        AND datetime >= ${r.from}::date AND datetime < ${r.to}::date + 1
    )
    SELECT
      count(*)::int AS attended,
      count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM appointments f
        WHERE f.client_id = attended.client_id AND f.datetime > now() AND f.cancelled_at IS NULL
      ))::int AS rebooked
    FROM attended
  `);
  return rows[0]!;
}

// Clientes en riesgo: atendidos en el período pero sin turno futuro agendado.
export function atRiskClients(db: TenantDb, r: ResolvedRange) {
  return db.execute<{
    clientId: string;
    firstName: string;
    lastName: string;
    lastVisit: string;
    visits: number;
  }>(sql`
    SELECT
      a.client_id AS "clientId",
      c.first_name AS "firstName",
      c.last_name AS "lastName",
      max(a.datetime)::text AS "lastVisit",
      count(*)::int AS visits
    FROM appointments a
    JOIN clients c ON c.id = a.client_id
    WHERE a.attendance = 'present' AND a.client_id IS NOT NULL
      AND a.datetime >= ${r.from}::date AND a.datetime < ${r.to}::date + 1
      AND c.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM appointments f
        WHERE f.client_id = a.client_id AND f.datetime > now() AND f.cancelled_at IS NULL
      )
    GROUP BY a.client_id, c.first_name, c.last_name
    ORDER BY max(a.datetime) DESC
    LIMIT 20
  `);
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
