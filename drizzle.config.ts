import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

// Generamos migraciones solo del schema global (public).
// Las tablas de tenant se aplican vía tenant-provisioning sobre cada schema nuevo.
export default defineConfig({
  schema: './src/db/global/schema.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? '',
  },
  verbose: true,
  strict: true,
});
