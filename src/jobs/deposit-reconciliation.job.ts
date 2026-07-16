import { and, eq, isNull } from 'drizzle-orm';
import { db, getTenantPool } from '../db/index.js';
import { tenants, tenantMpConnections } from '../db/global/schema.js';
import { moduleLogger } from '../lib/logger.js';
import * as repo from '../modules/deposits/repository.js';
import { expire, reconcilePendingDeposit } from '../modules/deposits/service.js';

const log = moduleLogger('deposit-reconciliation');
const TENANT_CONCURRENCY = 5;

// Concilia señas online cuyo webhook pudo perderse y expira los links vencidos.
// Cubre a los tenants con MercadoPago vinculado (los únicos que pueden tener
// señas online pendientes).
export async function runDepositReconciliation(): Promise<void> {
  const rows = await db
    .select({ tenantId: tenants.id, schemaName: tenants.schemaName })
    .from(tenants)
    .innerJoin(tenantMpConnections, eq(tenantMpConnections.tenantId, tenants.id))
    .where(and(eq(tenants.active, true), isNull(tenantMpConnections.revokedAt)));

  for (let i = 0; i < rows.length; i += TENANT_CONCURRENCY) {
    const batch = rows.slice(i, i + TENANT_CONCURRENCY);
    await Promise.allSettled(batch.map((t) => processTenant(t.tenantId, t.schemaName)));
  }
}

async function processTenant(tenantId: string, schemaName: string): Promise<void> {
  const tenantDb = getTenantPool(schemaName).db;
  const now = new Date();

  // 1) Expirar links vencidos y no pagados.
  const expired = await repo.findExpiredPending(tenantDb, now);
  for (const deposit of expired) {
    try {
      await expire(tenantDb, deposit, log);
    } catch (err) {
      log.warn({ err, depositId: deposit.id, tenantId }, 'No se pudo expirar la seña');
    }
  }

  // 2) Conciliar las pendientes vigentes (webhook perdido → buscar el pago).
  const pending = await repo.findPendingForReconciliation(tenantDb);
  for (const deposit of pending) {
    // Las recién expiradas ya no aplican.
    if (deposit.expiresAt && deposit.expiresAt < now) continue;
    try {
      await reconcilePendingDeposit(tenantId, tenantDb, deposit, log);
    } catch (err) {
      log.warn({ err, depositId: deposit.id, tenantId }, 'No se pudo conciliar la seña');
    }
  }
}
