import { readdir, readFile } from 'fs/promises';
import path from 'path';
import { eq } from 'drizzle-orm';
import { db, sql, getTenantPool, closeAll } from './index.js';
import { tenants } from './global/schema.js';

const MIGRATIONS_DIR = path.resolve('src/db/tenant-migrations');

async function ensureMigrationsTable(schemaName: string): Promise<void> {
  const { client } = getTenantPool(schemaName);
  await client.unsafe(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id serial PRIMARY KEY,
      filename text NOT NULL UNIQUE,
      applied_at timestamp NOT NULL DEFAULT now()
    )
  `);
}

async function getMigrationFiles(): Promise<string[]> {
  const files = await readdir(MIGRATIONS_DIR);
  return files.filter((f) => f.endsWith('.sql')).sort();
}

export async function runTenantMigrations(schemaName: string): Promise<void> {
  const { client } = getTenantPool(schemaName);

  await ensureMigrationsTable(schemaName);

  // Una sola transacción para todo lo pendiente: un crash a mitad de camino no
  // deja el schema a medio migrar. El advisory lock (transaccional, por schema)
  // evita que dos instancias/deploys migren el mismo schema en simultáneo.
  await client.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${schemaName}))`;

    const rows = await tx<{ filename: string }[]>`SELECT filename FROM _migrations`;
    const applied = new Set(rows.map((r) => r.filename));
    const files = await getMigrationFiles();
    const pending = files.filter((f) => !applied.has(f));

    for (const filename of pending) {
      const content = await readFile(path.join(MIGRATIONS_DIR, filename), 'utf-8');
      await tx.unsafe(content);
      await tx`INSERT INTO _migrations (filename) VALUES (${filename})`;
      console.log(`[tenant:${schemaName}] applied ${filename}`);
    }
  });
}

async function runAllTenantMigrations(): Promise<void> {
  const allTenants = await db
    .select({ schemaName: tenants.schemaName, slug: tenants.slug })
    .from(tenants)
    .where(eq(tenants.active, true));

  if (allTenants.length === 0) {
    console.log('No active tenants found, skipping tenant migrations.');
    return;
  }

  console.log(`Running tenant migrations for ${allTenants.length} tenant(s)...`);

  // En tandas: migrar todos los schemas a la vez abriría un pool por tenant en
  // simultáneo y agotaría max_connections de Postgres en el deploy.
  const CONCURRENCY = 8;
  const results: PromiseSettledResult<void>[] = [];
  for (let i = 0; i < allTenants.length; i += CONCURRENCY) {
    const batch = allTenants.slice(i, i + CONCURRENCY);
    results.push(
      ...(await Promise.allSettled(batch.map((t) => runTenantMigrations(t.schemaName)))),
    );
  }

  const failures = results
    .map((r, i) => ({ result: r, tenant: allTenants[i]! }))
    .filter((x) => x.result.status === 'rejected');

  if (failures.length > 0) {
    for (const { tenant, result } of failures) {
      console.error(
        `[tenant:${tenant.schemaName}] migration failed:`,
        (result as PromiseRejectedResult).reason,
      );
    }
    throw new Error(`${failures.length} tenant migration(s) failed`);
  }

  console.log('Tenant migrations complete.');
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;

if (invokedDirectly) {
  runAllTenantMigrations()
    .catch((err) => {
      console.error('Tenant migration failed:', err);
      process.exit(1);
    })
    .finally(() => closeAll());
}
