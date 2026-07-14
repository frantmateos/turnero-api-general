import { inArray } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAll, db, sql } from '../src/db/index.js';
import { tenants, users } from '../src/db/global/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { resolveGoogleUser, type GoogleProfile } from '../src/modules/auth/service.js';

// Logger no-op: resolveGoogleUser solo escribe info/error, no los inspeccionamos.
const log = { info() {}, warn() {}, error() {} } as unknown as FastifyBaseLogger;

const EMAILS = {
  fresh: 'google-fresh@testoauth.com',
  existing: 'google-existing@testoauth.com',
  unverified: 'google-unverified@testoauth.com',
};
const SUBS = {
  fresh: 'google-sub-fresh-0001',
  existing: 'google-sub-existing-0002',
  unverified: 'google-sub-unverified-0003',
};
const EXISTING_SCHEMA = 'tenant_testoauth_existing';

function profile(over: Partial<GoogleProfile> & Pick<GoogleProfile, 'sub' | 'email'>): GoogleProfile {
  return { emailVerified: true, firstName: 'Test', lastName: 'User', ...over };
}

// Borra usuarios/tenants/schemas creados por los tests (los tenants provisionados
// tienen slug aleatorio, así que resolvemos sus schemas vía tenant_id).
async function purge(): Promise<void> {
  const emails = Object.values(EMAILS);
  const us = await db.select().from(users).where(inArray(users.email, emails));
  const tenantIds = us.map((u) => u.tenantId).filter((id): id is string => !!id);

  const schemasToDrop = [EXISTING_SCHEMA];
  if (tenantIds.length > 0) {
    const ts = await db.select().from(tenants).where(inArray(tenants.id, tenantIds));
    schemasToDrop.push(...ts.map((t) => t.schemaName));
  }
  for (const schema of schemasToDrop) {
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  }

  await db.delete(users).where(inArray(users.email, emails));
  if (tenantIds.length > 0) await db.delete(tenants).where(inArray(tenants.id, tenantIds));
}

beforeAll(async () => {
  await purge();
  // Cuenta local previa (email + contraseña, sin Google) para el test de vínculo.
  const [tenant] = await db
    .insert(tenants)
    .values({
      name: 'Existing Clinic',
      schemaName: EXISTING_SCHEMA,
      slug: 'testoauth-existing',
      plan: 'trial',
      active: true,
    })
    .returning();
  await db.insert(users).values({
    tenantId: tenant!.id,
    email: EMAILS.existing,
    passwordHash: await hashPassword('LocalPass123!'),
    role: 'owner',
    firstName: 'Local',
    lastName: 'Owner',
    active: true,
    emailVerified: true,
  });
});

afterAll(async () => {
  await purge();
  await closeAll();
});

describe('resolveGoogleUser', () => {
  it('crea un tenant + owner nuevo cuando no hay match y el email está verificado', async () => {
    const user = await resolveGoogleUser(
      profile({ sub: SUBS.fresh, email: EMAILS.fresh, firstName: 'Fresh', lastName: 'One' }),
      log,
    );
    expect(user.email).toBe(EMAILS.fresh);
    expect(user.googleId).toBe(SUBS.fresh);
    expect(user.role).toBe('owner');
    expect(user.passwordHash).toBeNull();
    expect(user.emailVerified).toBe(true);
    expect(user.tenantId).toBeTruthy();

    // El schema del tenant se provisionó de verdad.
    const [tenant] = await db.select().from(tenants).where(inArray(tenants.id, [user.tenantId!]));
    const schemaRows = await sql`
      SELECT schema_name FROM information_schema.schemata WHERE schema_name = ${tenant!.schemaName}
    `;
    expect(schemaRows.length).toBe(1);
  });

  it('vincula google_id a una cuenta local existente (match por email), sin crear tenant', async () => {
    const before = await db.select().from(tenants);
    const user = await resolveGoogleUser(
      profile({ sub: SUBS.existing, email: EMAILS.existing }),
      log,
    );
    expect(user.email).toBe(EMAILS.existing);
    expect(user.googleId).toBe(SUBS.existing);
    // Conserva la contraseña local y el mismo tenant.
    expect(user.passwordHash).not.toBeNull();
    const after = await db.select().from(tenants);
    expect(after.length).toBe(before.length); // no se creó ningún tenant nuevo
  });

  it('es idempotente: un segundo login con el mismo google_id devuelve el mismo usuario', async () => {
    const first = await resolveGoogleUser(profile({ sub: SUBS.existing, email: EMAILS.existing }), log);
    const second = await resolveGoogleUser(profile({ sub: SUBS.existing, email: EMAILS.existing }), log);
    expect(second.id).toBe(first.id);
  });

  it('rechaza el vínculo por email si Google no verificó el email', async () => {
    await expect(
      resolveGoogleUser(
        profile({ sub: SUBS.unverified, email: EMAILS.unverified, emailVerified: false }),
        log,
      ),
    ).rejects.toMatchObject({ code: 'GOOGLE_EMAIL_NOT_VERIFIED' });

    // No debe haber creado ningún usuario con ese email.
    const created = await db.select().from(users).where(inArray(users.email, [EMAILS.unverified]));
    expect(created.length).toBe(0);
  });

  it('un match por google_id ignora email_verified (la titularidad ya está probada)', async () => {
    // SUBS.fresh ya tiene google_id de la primera prueba: aunque venga sin
    // verificar, se resuelve por google_id sin lanzar.
    const user = await resolveGoogleUser(
      profile({ sub: SUBS.fresh, email: EMAILS.fresh, emailVerified: false }),
      log,
    );
    expect(user.googleId).toBe(SUBS.fresh);
    expect(user.email).toBe(EMAILS.fresh);
  });
});
