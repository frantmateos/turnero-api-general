import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeAll, db, sql } from '../src/db/index.js';
import { tenants, users } from '../src/db/global/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import { buildApp } from '../src/server.js';

// El token plano de la invitación solo existe dentro del email: lo interceptamos
// acá para poder seguir el flujo completo (invitar → aceptar → operar).
const sentInvites: { to: string; token: string }[] = [];
vi.mock('../src/lib/email.js', () => ({
  sendInviteEmail: async (to: string, data: { token: string }) => {
    sentInvites.push({ to, token: data.token });
  },
  sendPasswordResetEmail: async () => {},
}));

const SLUG = 'testinvite';
const PASSWORD = 'Test1234!';
const ADMIN_EMAIL = 'admin@testinvite.com';
const INVITED_EMAIL = 'staff@testinvite.com';
const EMAILS = [ADMIN_EMAIL, INVITED_EMAIL];

let app: FastifyInstance;
let tenantId: string;
let adminToken: string;

async function login(email: string, password = PASSWORD): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password },
  });
  expect(res.statusCode).toBe(200);
  return res.json().data.accessToken;
}

function as(token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

async function purge(): Promise<void> {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(inArray(users.email, EMAILS));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));
}

beforeAll(async () => {
  await purge();
  app = await buildApp();
  await app.ready();

  const tenant = await createTenantSchema({ slug: SLUG, name: 'Invite Test', failIfExists: false });
  tenantId = tenant.id;

  await db.insert(users).values({
    tenantId,
    email: ADMIN_EMAIL,
    passwordHash: await hashPassword(PASSWORD),
    role: 'owner',
    firstName: 'Ad',
    lastName: 'Min',
    active: true,
    emailVerified: true,
  });
  adminToken = await login(ADMIN_EMAIL);
});

afterAll(async () => {
  await app.close();
  await purge();
  await closeAll();
});

describe('Invitación de usuarios', () => {
  let invitedId: string;

  it('invita a un administrativo y queda pendiente, sin poder loguearse', async () => {
    const res = await as(adminToken, 'POST', `/api/v1/${tenantId}/users`, {
      email: INVITED_EMAIL,
      firstName: 'Sta',
      lastName: 'Ff',
      role: 'staff',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('pending');
    invitedId = res.json().data.id;
    expect(sentInvites.at(-1)?.to).toBe(INVITED_EMAIL);

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: INVITED_EMAIL, password: PASSWORD },
    });
    expect(login.statusCode).toBe(401);
  });

  it('rechaza invitar un email que ya tiene cuenta', async () => {
    const res = await as(adminToken, 'POST', `/api/v1/${tenantId}/users`, {
      email: ADMIN_EMAIL,
      firstName: 'Dup',
      lastName: 'Li',
      role: 'staff',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('EMAIL_TAKEN');
  });

  it('acepta la invitación con contraseña y deja la sesión abierta', async () => {
    const token = sentInvites.at(-1)!.token;

    const preview = await app.inject({ method: 'GET', url: `/api/v1/auth/invite/${token}` });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data.email).toBe(INVITED_EMAIL);
    expect(preview.json().data.clinicName).toBe('Invite Test');

    const accepted = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/accept-invite',
      payload: { token, password: 'Nueva1234!' },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().data.user.role).toBe('staff');

    // El token se consume: no sirve para una segunda alta.
    const reused = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/accept-invite',
      payload: { token, password: 'Otra1234!' },
    });
    expect(reused.statusCode).toBe(404);
  });

  it('el administrativo opera la agenda pero no ve reportes ni usuarios', async () => {
    const staffToken = await login(INVITED_EMAIL, 'Nueva1234!');

    expect((await as(staffToken, 'GET', `/api/v1/${tenantId}/appointments?date=2026-01-01`)).statusCode).toBe(200);
    expect((await as(staffToken, 'GET', `/api/v1/${tenantId}/treatments`)).statusCode).toBe(200);

    const createTreatment = await as(staffToken, 'POST', `/api/v1/${tenantId}/treatments`, {
      name: 'X',
      price: 1,
      durationMinutes: 30,
    });
    expect(createTreatment.statusCode).toBe(403);
    expect(createTreatment.json().code).toBe('FORBIDDEN_ROLE');

    expect((await as(staffToken, 'GET', `/api/v1/${tenantId}/reports/summary`)).statusCode).toBe(403);
    expect((await as(staffToken, 'GET', `/api/v1/${tenantId}/users`)).statusCode).toBe(403);
  });

  it('cambiar el rol aplica sin esperar a que expire el token viejo', async () => {
    const staffToken = await login(INVITED_EMAIL, 'Nueva1234!');
    expect((await as(staffToken, 'GET', `/api/v1/${tenantId}/reports/summary`)).statusCode).toBe(403);

    await as(adminToken, 'PATCH', `/api/v1/${tenantId}/users/${invitedId}`, { role: 'admin' });

    // Mismo access token (sigue diciendo staff): el rol se lee de la DB.
    expect((await as(staffToken, 'GET', `/api/v1/${tenantId}/users`)).statusCode).toBe(200);

    await as(adminToken, 'PATCH', `/api/v1/${tenantId}/users/${invitedId}`, { role: 'staff' });
  });

  it('desactivar al usuario le corta el acceso', async () => {
    const res = await as(adminToken, 'DELETE', `/api/v1/${tenantId}/users/${invitedId}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('disabled');

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: INVITED_EMAIL, password: 'Nueva1234!' },
    });
    expect(login.statusCode).toBe(401);
  });

  it('no permite tocar la propia cuenta ni al dueño', async () => {
    const me = await db.select().from(users).where(eq(users.email, ADMIN_EMAIL)).limit(1);
    const res = await as(adminToken, 'PATCH', `/api/v1/${tenantId}/users/${me[0]!.id}`, {
      role: 'staff',
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('CANNOT_EDIT_SELF');
  });
});
