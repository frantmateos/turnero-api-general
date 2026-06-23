import { db, sql } from './index.js';
import { tenants } from './global/schema.js';

// Aplica la modalidad de pago de paquetes (pagado_completo | pago_por_sesion) a
// TODOS los schemas de tenant ya provisionados: agrega columnas a
// paquetes_cliente, crea la tabla pagos_paquete y sus índices. Todo idempotente
// (IF NOT EXISTS), no reescribe datos: seguro en producción.
async function main(): Promise<void> {
  const rows = await db
    .select({ schemaName: tenants.schemaName, slug: tenants.slug })
    .from(tenants);

  console.log(`Aplicando modalidad de pago de paquetes a ${rows.length} tenant(s)...`);

  let ok = 0;
  let fail = 0;
  for (const t of rows) {
    const s = `"${t.schemaName}"`;
    const stmts = [
      `ALTER TABLE ${s}.paquetes_cliente ADD COLUMN IF NOT EXISTS modalidad_pago text NOT NULL DEFAULT 'pagado_completo'`,
      `ALTER TABLE ${s}.paquetes_cliente ADD COLUMN IF NOT EXISTS precio_por_sesion numeric(10,2) NOT NULL DEFAULT 0`,
      `CREATE TABLE IF NOT EXISTS ${s}.pagos_paquete (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        paquete_id uuid NOT NULL REFERENCES ${s}.paquetes_cliente(id),
        monto numeric(10,2) NOT NULL,
        metodo text NOT NULL,
        fecha timestamp NOT NULL DEFAULT now(),
        notas text
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pagos_paquete_paquete_id ON ${s}.pagos_paquete (paquete_id)`,
      `CREATE INDEX IF NOT EXISTS idx_pagos_paquete_fecha ON ${s}.pagos_paquete (fecha)`,
    ];
    try {
      for (const stmt of stmts) await sql.unsafe(stmt);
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
  console.error('Error en backfill de modalidad de paquetes:', err);
  process.exit(1);
});
