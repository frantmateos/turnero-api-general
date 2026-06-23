import { db, sql } from './index.js';
import { tenants } from './global/schema.js';

// Hace nullable la columna turnos.empleada_id en TODOS los schemas de tenant ya
// provisionados (operador opcional). El ALTER ... DROP NOT NULL es idempotente y
// no reescribe la tabla ni toca datos, así que es seguro en producción.
async function main(): Promise<void> {
  const rows = await db
    .select({ schemaName: tenants.schemaName, slug: tenants.slug })
    .from(tenants);

  console.log(`Haciendo empleada_id nullable en ${rows.length} tenant(s)...`);

  let ok = 0;
  let fail = 0;
  for (const t of rows) {
    const stmt = `ALTER TABLE "${t.schemaName}".turnos ALTER COLUMN empleada_id DROP NOT NULL`;
    try {
      await sql.unsafe(stmt);
      console.log(`   ✓ ${t.slug} (${t.schemaName})`);
      ok++;
    } catch (err) {
      console.error(`   ✗ ${t.slug}: ${(err as Error).message}`);
      fail++;
    }
  }

  console.log(`\nListo. ${ok} aplicados, ${fail} con error.`);
  await sql.end();
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Error en backfill de empleada_id nullable:', err);
  process.exit(1);
});
