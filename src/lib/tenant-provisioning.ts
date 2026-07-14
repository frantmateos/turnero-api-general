import { eq } from 'drizzle-orm';
import { db, sql } from '../db/index.js';
import { runTenantMigrations } from '../db/tenant-migrate.js';
import { tenants, type Tenant } from '../db/global/schema.js';
import { AppError } from './errors.js';
import { invalidateTenantCache } from './tenant.js';

export function schemaNameFor(slug: string): string {
  return `tenant_${slug.replace(/-/g, '_')}`;
}

const SAFE_IDENTIFIER = /^[a-z][a-z0-9_]*$/;

function assertSafeIdentifier(identifier: string): void {
  if (!SAFE_IDENTIFIER.test(identifier)) {
    throw new AppError(400, 'INVALID_SLUG', `Invalid schema identifier: ${identifier}`);
  }
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export async function generateUniqueSlug(base: string): Promise<string> {
  const baseSlug = slugify(base);
  if (!baseSlug) throw new AppError(400, 'INVALID_NAME', 'Business name did not produce a valid slug');

  let slug = baseSlug;
  let n = 1;
  while (true) {
    const existing = await db
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.slug, slug))
      .limit(1);
    if (existing.length === 0) return slug;
    n++;
    slug = `${baseSlug}-${n}`;
  }
}

// Kept for backfill-indexes.ts which uses CONCURRENTLY to add indexes to existing schemas.
export const TENANT_INDEXES: { name: string; target: string }[] = [
  { name: 'idx_appointment_payments_appointment_id', target: 'appointment_payments (appointment_id)' },
  { name: 'idx_appointment_payments_date', target: 'appointment_payments (date)' },
  { name: 'idx_package_payments_package_id', target: 'package_payments (package_id)' },
  { name: 'idx_package_payments_date', target: 'package_payments (date)' },
  { name: 'idx_sale_payments_sale_id', target: 'sale_payments (sale_id)' },
  { name: 'idx_sale_payments_date', target: 'sale_payments (date)' },
  { name: 'idx_appointments_datetime', target: 'appointments (datetime)' },
  { name: 'idx_appointments_client_id', target: 'appointments (client_id)' },
  { name: 'idx_appointments_employee_id', target: 'appointments (employee_id)' },
  { name: 'idx_appointments_treatment_id', target: 'appointments (treatment_id)' },
  { name: 'idx_appointments_room_datetime', target: 'appointments (room, datetime)' },
  { name: 'idx_appointments_present_datetime', target: "appointments (datetime) WHERE attendance = 'present'" },
  { name: 'idx_product_sales_date', target: 'product_sales (date)' },
  { name: 'idx_product_sales_client_id', target: 'product_sales (client_id)' },
  { name: 'idx_product_sales_product_id', target: 'product_sales (product_id)' },
  { name: 'idx_packages_client_id', target: 'packages (client_id)' },
  { name: 'idx_package_treatments_package_id', target: 'package_treatments (package_id)' },
  { name: 'idx_appointments_package_id', target: 'appointments (package_id)' },
  { name: 'idx_cash_expenses_cash_register_id', target: 'cash_expenses (cash_register_id)' },
  { name: 'idx_appointments_pending_payment', target: "appointments (payment_status) WHERE attendance = 'present'" },
  { name: 'idx_package_treatments_treatment_id', target: 'package_treatments (treatment_id)' },
  // 0009_performance_indexes.sql (idx_cash_registers_date se eliminó ahí:
  // redundante con el UNIQUE de cash_registers.date)
  { name: 'idx_appointments_package_treatment_id', target: 'appointments (package_treatment_id) WHERE package_treatment_id IS NOT NULL' },
  { name: 'idx_product_sales_pending', target: "product_sales (date) WHERE payment_status IN ('pending', 'partial')" },
  { name: 'idx_clients_first_name_trgm', target: 'clients USING gin (first_name public.gin_trgm_ops)' },
  { name: 'idx_clients_last_name_trgm', target: 'clients USING gin (last_name public.gin_trgm_ops)' },
  { name: 'idx_clients_phone_trgm', target: 'clients USING gin (phone public.gin_trgm_ops)' },
  { name: 'idx_clients_active_name', target: 'clients (last_name, first_name) WHERE deleted_at IS NULL' },
];

export async function applyTenantSchemaDdl(schemaName: string): Promise<void> {
  await runTenantMigrations(schemaName);
}

export interface CreateTenantSchemaInput {
  slug: string;
  name: string;
  plan?: string;
  failIfExists?: boolean;
}

export async function createTenantSchema(input: CreateTenantSchemaInput): Promise<Tenant> {
  const slug = input.slug.trim().toLowerCase();
  const schemaName = schemaNameFor(slug);
  const failIfExists = input.failIfExists ?? true;
  assertSafeIdentifier(schemaName);

  if (failIfExists) {
    const exists = await sql`
      SELECT schema_name FROM information_schema.schemata WHERE schema_name = ${schemaName}
    `;
    if (exists.length > 0) {
      throw new AppError(409, 'SCHEMA_EXISTS', `Schema ${schemaName} already exists. Contact support.`);
    }
  }

  await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
  await applyTenantSchemaDdl(schemaName);

  // Sembramos clinic_name con el nombre del negocio para que venga pre-cargado
  // (editable en Configuración). ON CONFLICT DO NOTHING: no pisa un valor ya
  // cargado si el tenant se re-provisiona. schemaName ya fue validado arriba.
  await sql.unsafe(
    `INSERT INTO "${schemaName}".settings (key, value)
     VALUES ('clinic_name', $1)
     ON CONFLICT (key) DO NOTHING`,
    [input.name],
  );

  const existing = await db.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
  if (existing[0]) {
    const [updated] = await db
      .update(tenants)
      .set({ name: input.name, plan: input.plan ?? existing[0].plan, active: true })
      .where(eq(tenants.id, existing[0].id))
      .returning();
    invalidateTenantCache(existing[0].id);
    return updated!;
  }

  const [created] = await db
    .insert(tenants)
    .values({
      name: input.name,
      schemaName,
      slug,
      plan: input.plan ?? 'trial',
      trialEndsAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    })
    .returning();
  return created!;
}
