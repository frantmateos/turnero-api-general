import { and, eq, lt, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { tenants } from '../db/global/schema.js';
import { invalidateTenantCache } from '../lib/tenant.js';
import { moduleLogger } from '../lib/logger.js';

const log = moduleLogger('past-due-enforcement');
const GRACE_DAYS = 7;

async function findExpiredGracePeriods() {
  return db
    .select()
    .from(tenants)
    .where(
      and(
        eq(tenants.subscriptionStatus, 'past_due'),
        eq(tenants.active, true),
        isNotNull(tenants.pastDueAt),
        lt(tenants.pastDueAt, sql`now() - interval '${sql.raw(String(GRACE_DAYS))} days'`),
      ),
    );
}

async function blockGraceExpired(id: string): Promise<void> {
  await db.update(tenants).set({ active: false }).where(eq(tenants.id, id));
  invalidateTenantCache(id);
}

// Job diario: bloquea los tenants con past_due cuyo período de gracia (7 días)
// ya venció. Un fallo en un tenant individual se logea sin cortar el resto.
export async function runPastDueEnforcement(): Promise<void> {
  const expired = await findExpiredGracePeriods();
  log.info({ candidates: expired.length }, 'Past-due enforcement iniciado');
  let blocked = 0;

  for (const tenant of expired) {
    try {
      await blockGraceExpired(tenant.id);
      blocked += 1;
    } catch (err) {
      log.error({ err, tenantId: tenant.id }, 'Error bloqueando tenant');
    }
  }

  log.info({ blocked }, 'Past-due enforcement completado: tenants bloqueados por gracia vencida');
}
