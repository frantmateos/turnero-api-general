import { sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { AppError } from './errors.js';

type DateCol = AnyColumn | SQL;

const AR_TIMEZONE = 'America/Argentina/Buenos_Aires';

// Fecha local de Argentina (YYYY-MM-DD) calculada en proceso, sin round trip a
// la DB. en-CA formatea exactamente como ISO date.
export function localToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: AR_TIMEZONE }).format(new Date());
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function spanDays(from: string, to: string): number {
  const ms = new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime();
  return Math.round(ms / 86_400_000) + 1;
}

// Resuelve un rango pedido por el cliente aplicando defaults y tope de tamaño.
// Sin esto, los listados/reportes sin filtros escanean y devuelven la historia
// completa del tenant, que crece sin límite.
// - sin from/to: últimos `defaultDays` días (hasta hoy inclusive)
// - solo from: hasta min(from + maxDays - 1, derivado) — el tope acota el scan
// - solo to: desde to - defaultDays + 1
// - ambos: se validan (orden y tamaño <= maxDays)
export function resolveRange(
  query: { from?: string; to?: string },
  opts: { defaultDays: number; maxDays: number },
): { from: string; to: string } {
  const today = localToday();
  let { from, to } = query;

  if (!from && !to) {
    to = today;
    from = addDays(today, -(opts.defaultDays - 1));
  } else if (from && !to) {
    to = addDays(from, opts.maxDays - 1);
    const cappedToday = today > from ? today : from;
    if (to > cappedToday) to = cappedToday;
  } else if (!from && to) {
    from = addDays(to, -(opts.defaultDays - 1));
  }

  if (from! > to!) {
    throw new AppError(400, 'INVALID_RANGE', 'El rango de fechas es inválido (from > to)');
  }
  if (spanDays(from!, to!) > opts.maxDays) {
    throw new AppError(
      400,
      'RANGE_TOO_LARGE',
      `El rango pedido supera el máximo de ${opts.maxDays} días`,
    );
  }
  return { from: from!, to: to! };
}

// Período inmediatamente anterior, del mismo largo, para comparar contra el
// rango actual (ej. últimos 30 días vs los 30 previos). Ambos inclusive.
export function previousRange(from: string, to: string): { from: string; to: string } {
  const days = spanDays(from, to);
  return { from: addDays(from, -days), to: addDays(from, -1) };
}

// One calendar day: [date, date + 1). date = 'YYYY-MM-DD'.
export function dayRange(col: DateCol, date: string): SQL[] {
  return [sql`${col} >= ${date}::date`, sql`${col} < ${date}::date + 1`];
}

// Inclusive range between from and to (both optional). to is inclusive,
// so the upper bound is `to + 1` (half-open).
export function dateRange(col: DateCol, from?: string, to?: string): SQL[] {
  const conds: SQL[] = [];
  if (from) conds.push(sql`${col} >= ${from}::date`);
  if (to) conds.push(sql`${col} < ${to}::date + 1`);
  return conds;
}

// Full month: [month-01, month-01 + 1 month). month = 'YYYY-MM'.
export function monthRange(col: DateCol, month: string): SQL[] {
  return [
    sql`${col} >= (${month} || '-01')::date`,
    sql`${col} < (${month} || '-01')::date + interval '1 month'`,
  ];
}
