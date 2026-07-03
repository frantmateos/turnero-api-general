import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import { config } from '../config/index.js';
import * as globalSchema from './global/schema.js';
import * as tenantSchema from './tenant/schema.js';

// Ajuste de pools: idle_timeout cierra conexiones ociosas (un tenant inactivo
// deja de retener conexiones a Postgres), y max_lifetime recicla conexiones viejas
// (evita conexiones rancias y ayuda en failovers). Resultado: el total de
// conexiones escala con los tenants ACTIVOS, no con los registrados. postgres.js
// reabre conexiones bajo demanda cuando el tenant vuelve a consultar.
const POOL_TUNING = {
  idle_timeout: 20, // segundos ocioso antes de cerrar una conexión
  max_lifetime: 60 * 30, // 30 min de vida máxima por conexión
} as const;

// Pool global (schema public). Sus conexiones nunca cambian el search_path.
export const sql = postgres(config.databaseUrl, { max: 10, ...POOL_TUNING });
export const db = drizzle(sql, { schema: globalSchema });

export { globalSchema, tenantSchema };

export type GlobalDb = PostgresJsDatabase<typeof globalSchema>;
export type TenantDb = PostgresJsDatabase<typeof tenantSchema>;

// Transacción de un TenantDb (lo que recibe el callback de db.transaction).
// TenantDbOrTx permite que un repo corra igual dentro o fuera de una
// transacción: pasarle una tx anida como SAVEPOINT.
export type TenantTx = Parameters<Parameters<TenantDb['transaction']>[0]>[0];
export type TenantDbOrTx = TenantDb | TenantTx;

// Cache de pools por tenant. Cada pool fija el search_path a nivel de conexión
// (parámetro de arranque), por lo que todas sus conexiones ya apuntan al schema
// del tenant sin necesidad de SET por query. Evita la contaminación del pool
// global y es compatible con drizzle (a diferencia de una conexión reservada).
interface TenantPool {
  client: Sql;
  db: TenantDb;
}

const tenantPools = new Map<string, TenantPool>();

export function getTenantPool(schemaName: string): TenantPool {
  let entry = tenantPools.get(schemaName);
  if (!entry) {
    const client = postgres(config.databaseUrl, {
      // max: 5 deja margen para el fan-out de queries en paralelo (Promise.all)
      // dentro de un mismo request sin serializarlas. idle_timeout las libera
      // cuando el tenant queda inactivo.
      max: 5,
      ...POOL_TUNING,
      connection: {
        search_path: `${schemaName}, public`,
        timezone: 'America/Argentina/Buenos_Aires',
      },
    });
    entry = { client, db: drizzle(client, { schema: tenantSchema }) };
    tenantPools.set(schemaName, entry);
  }
  return entry;
}

export function getTenantDb(schemaName: string): TenantDb {
  return getTenantPool(schemaName).db;
}

// Returns CURRENT_DATE from the tenant pool connection, which has timezone set to
// America/Argentina/Buenos_Aires — safe fallback when the client doesn't send localDate.
export async function currentLocalDate(schemaName: string): Promise<string> {
  const { client } = getTenantPool(schemaName);
  const [row] = await client<[{ d: string }]>`SELECT CURRENT_DATE::text AS d`;
  return row!.d;
}

// Cierra el pool global y todos los pools de tenant (para tests y shutdown).
export async function closeAll(): Promise<void> {
  await Promise.all([...tenantPools.values()].map((p) => p.client.end()));
  tenantPools.clear();
  await sql.end();
}
