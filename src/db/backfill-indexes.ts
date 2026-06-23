import { db, sql } from './index.js';
import { tenants } from './global/schema.js';
import { TENANT_INDEXES } from '../lib/tenant-provisioning.js';

// Aplica los índices del tenant (TENANT_INDEXES) a TODOS los schemas de tenant
// ya provisionados. Usa CREATE INDEX CONCURRENTLY para no bloquear escrituras en
// producción; por eso cada statement corre por separado (CONCURRENTLY no puede ir
// dentro de una transacción) y la tabla se referencia calificada por schema, así
// no dependemos del search_path.
async function main(): Promise<void> {
  const rows = await db
    .select({ schemaName: tenants.schemaName, slug: tenants.slug })
    .from(tenants);

  console.log(`Aplicando ${TENANT_INDEXES.length} índices a ${rows.length} tenant(s)...`);

  let ok = 0;
  let fail = 0;
  for (const t of rows) {
    console.log(`\n→ ${t.slug} (${t.schemaName})`);
    for (const idx of TENANT_INDEXES) {
      const stmt = `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${idx.name} ON "${t.schemaName}".${idx.target}`;
      try {
        await sql.unsafe(stmt);
        console.log(`   ✓ ${idx.name}`);
        ok++;
      } catch (err) {
        // No abortamos: un índice que falla (p.ej. quedó INVALID por una corrida
        // previa interrumpida) no debe frenar al resto. Se reporta para revisarlo.
        console.error(`   ✗ ${idx.name}: ${(err as Error).message}`);
        fail++;
      }
    }
  }

  console.log(`\nListo. ${ok} aplicados, ${fail} con error.`);
  await sql.end();
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Error en backfill de índices:', err);
  process.exit(1);
});
