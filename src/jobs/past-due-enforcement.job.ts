import { and, eq, lt, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { tenants } from '../db/global/schema.js';
import { invalidateTenantCache } from '../lib/tenant.js';
import { moduleLogger } from '../lib/logger.js';
import { GRACE_DAYS } from '../modules/billing/constants.js';

const log = moduleLogger('past-due-enforcement');

// Job diario: bloquea en un solo UPDATE los tenants con past_due cuyo período
// de gracia ya venció.
export async function runPastDueEnforcement(): Promise<void> {
  const rows = await db
    .update(tenants)
    .set({ active: false })
    .where(
      and(
        eq(tenants.subscriptionStatus, 'past_due'),
        eq(tenants.active, true),
        isNotNull(tenants.pastDueAt),
        lt(tenants.pastDueAt, sql`now() - interval '${sql.raw(String(GRACE_DAYS))} days'`),
      ),
    )
    .returning({ id: tenants.id });

  for (const row of rows) invalidateTenantCache(row.id);
  log.info({ blocked: rows.length }, 'Past-due enforcement completado');
}
