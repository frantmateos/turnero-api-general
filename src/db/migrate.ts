import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { db, sql } from './index.js';

// Aplica las migraciones del schema global (public).
async function main(): Promise<void> {
  console.log('Aplicando migraciones del schema global...');
  await migrate(db, { migrationsFolder: './src/db/migrations' });
  console.log('Migraciones aplicadas correctamente.');
  await sql.end();
}

main().catch((err) => {
  console.error('Error aplicando migraciones:', err);
  process.exit(1);
});
