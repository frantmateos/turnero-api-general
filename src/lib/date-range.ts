import { sql, type AnyColumn, type SQL } from 'drizzle-orm';

type DateCol = AnyColumn | SQL;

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
