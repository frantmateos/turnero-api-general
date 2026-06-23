import { eq } from 'drizzle-orm';
import { db, getTenantPool, sql } from '../db/index.js';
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

const TENANT_TABLES_DDL = `
CREATE TABLE IF NOT EXISTS employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name text NOT NULL,
  last_name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  color text,
  shift text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS treatments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text,
  duration_minutes integer NOT NULL DEFAULT 60,
  price numeric(10,2) NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name text NOT NULL,
  last_name text NOT NULL,
  phone text,
  email text,
  birth_date date,
  notes text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  name text NOT NULL DEFAULT '',
  total_sessions integer NOT NULL,
  used_sessions integer NOT NULL DEFAULT 0,
  total_price numeric(10,2) NOT NULL,
  payment_mode text NOT NULL DEFAULT 'full_payment',
  purchase_date date NOT NULL DEFAULT CURRENT_DATE,
  active boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS package_treatments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id uuid NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  treatment_id uuid NOT NULL REFERENCES treatments(id),
  UNIQUE(package_id, treatment_id)
);

CREATE TABLE IF NOT EXISTS appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid REFERENCES clients(id),
  treatment_id uuid NOT NULL REFERENCES treatments(id),
  employee_id uuid REFERENCES employees(id),
  package_id uuid REFERENCES packages(id),
  room integer NOT NULL,
  datetime timestamptz NOT NULL,
  duration_minutes integer NOT NULL,
  attendance text NOT NULL DEFAULT 'expected',
  payment_status text NOT NULL DEFAULT 'unpaid',
  amount_paid numeric(10,2) NOT NULL DEFAULT 0,
  price numeric(10,2),
  notes text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS appointment_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id uuid NOT NULL REFERENCES appointments(id),
  amount numeric(10,2) NOT NULL,
  method text NOT NULL,
  status text NOT NULL DEFAULT 'paid',
  date timestamp NOT NULL DEFAULT now(),
  notes text
);

CREATE TABLE IF NOT EXISTS package_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id uuid NOT NULL REFERENCES packages(id),
  amount numeric(10,2) NOT NULL,
  method text NOT NULL,
  date timestamp NOT NULL DEFAULT now(),
  notes text
);

CREATE TABLE IF NOT EXISTS products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  brand text,
  price numeric(10,2) NOT NULL,
  stock integer NOT NULL DEFAULT 0,
  min_stock integer NOT NULL DEFAULT 5,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS product_sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid REFERENCES clients(id),
  product_id uuid NOT NULL REFERENCES products(id),
  quantity integer NOT NULL DEFAULT 1,
  unit_price numeric(10,2) NOT NULL,
  payment_method text,
  payment_status text NOT NULL DEFAULT 'paid',
  amount_paid numeric(10,2) NOT NULL DEFAULT 0,
  date timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sale_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL REFERENCES product_sales(id),
  amount numeric(10,2) NOT NULL,
  method text NOT NULL,
  date timestamp NOT NULL DEFAULT now(),
  notes text
);

CREATE TABLE IF NOT EXISTS cash_registers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date date UNIQUE NOT NULL,
  opening_balance numeric(10,2) NOT NULL DEFAULT 0,
  closing_balance numeric(10,2),
  closed boolean NOT NULL DEFAULT false,
  opening_notes text,
  closing_notes text,
  opened_by_id uuid,
  closed_by_id uuid,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text UNIQUE NOT NULL,
  value text NOT NULL,
  description text
);

CREATE TABLE IF NOT EXISTS cash_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cash_register_id uuid NOT NULL REFERENCES cash_registers(id),
  type text NOT NULL,
  amount numeric(10,2) NOT NULL,
  description text NOT NULL,
  recorded_by_id uuid,
  created_at timestamp NOT NULL DEFAULT now()
);
`;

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
  // cash_registers.date: hit on every payment recording (findToday)
  { name: 'idx_cash_registers_date', target: 'cash_registers (date)' },
  // partial index for pending-payments dashboard query (attendance=present + paymentStatus filter)
  { name: 'idx_appointments_pending_payment', target: "appointments (payment_status) WHERE attendance = 'present'" },
  // reverse lookup: does a treatment belong to a given package?
  { name: 'idx_package_treatments_treatment_id', target: 'package_treatments (treatment_id)' },
];

const TENANT_INDEXES_DDL = TENANT_INDEXES.map(
  (i) => `CREATE INDEX IF NOT EXISTS ${i.name} ON ${i.target};`,
).join('\n');

export async function applyTenantSchemaDdl(schemaName: string): Promise<void> {
  const { client } = getTenantPool(schemaName);
  await client.unsafe(TENANT_TABLES_DDL);
  await client.unsafe(TENANT_INDEXES_DDL);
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
