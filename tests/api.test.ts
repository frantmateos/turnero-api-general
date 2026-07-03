import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAll, db, sql } from '../src/db/index.js';
import { tenants, users } from '../src/db/global/schema.js';
import { hashPassword, invalidateUserActiveCache } from '../src/lib/auth.js';
import { createTenantSchema, schemaNameFor } from '../src/lib/tenant-provisioning.js';
import { buildApp } from '../src/server.js';

const SLUG = 'testauto';
const OWNER_EMAIL = 'owner@testauto.com';
const PASSWORD = 'Test1234!';

let app: FastifyInstance;
let token: string;
let tenantId: string;
let employeeId: string;
let treatmentId: string;
let clientId: string;

function tenantUrl(path: string): string {
  return `/api/v1/${tenantId}${path}`;
}

function authReq(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));

  app = await buildApp();
  await app.ready();

  const tenant = await createTenantSchema({ slug: SLUG, name: 'Test Auto', failIfExists: false });
  tenantId = tenant.id;

  const passwordHash = await hashPassword(PASSWORD);
  await db.insert(users).values({
    tenantId: tenant.id,
    email: OWNER_EMAIL,
    passwordHash,
    role: 'owner',
    firstName: 'Owner',
    lastName: 'Test',
    active: true,
    emailVerified: true,
  });

  const loginRes = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: OWNER_EMAIL, password: PASSWORD },
  });
  expect(loginRes.statusCode).toBe(200);
  const d = loginRes.json().data;
  token = d.accessToken;

  const emp = await authReq('POST', tenantUrl('/employees'), { firstName: 'Ana', lastName: 'Test' });
  employeeId = emp.json().data.id;

  const trat = await authReq('POST', tenantUrl('/treatments'), {
    name: 'Servicio Test',
    price: 5000,
    durationMinutes: 60,
  });
  treatmentId = trat.json().data.id;

  const cli = await authReq('POST', tenantUrl('/clients'), { firstName: 'Cli', lastName: 'Ente' });
  clientId = cli.json().data.id;
});

afterAll(async () => {
  await app.close();
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));
  await closeAll();
});

describe('Auth', () => {
  it('login with correct credentials returns token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: OWNER_EMAIL, password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.accessToken).toBeTypeOf('string');
    expect(res.json().data.user.email).toBe(OWNER_EMAIL);
    expect(res.json().data.user.tenantId).toBe(tenantId);
  });

  it('login with wrong credentials returns 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: OWNER_EMAIL, password: 'wrongpassword' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('INVALID_CREDENTIALS');
  });

  it('login returns accessToken and sets httpOnly refresh cookie', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: OWNER_EMAIL, password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    const d = res.json().data;
    expect(d.accessToken).toBeTypeOf('string');
    // El refresh token no viaja en el body: va en una cookie httpOnly.
    expect(d.refreshToken).toBeUndefined();
    const cookie = res.cookies.find((c) => c.name === 'refresh_token');
    expect(cookie?.value).toBeTypeOf('string');
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.path).toBe('/api/v1/auth');
  });

  it('register creates account and logs the user in', async () => {
    const email = `nuevo_${Date.now()}@test.com`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        businessName: 'Test Nuevo',
        email,
        password: PASSWORD,
        firstName: 'Nuevo',
        lastName: 'Test',
      },
    });
    expect(res.statusCode).toBe(200);
    // Registration auto-verifies and logs the user in (no email verification step).
    expect(res.json().data.accessToken).toBeTruthy();
    expect(res.json().data.tenantId).toBeTruthy();
    expect(res.json().data.user.email).toBe(email);
    expect(res.json().data.user.emailVerified).toBe(true);

    const [u] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (u?.tenantId) {
      const [t] = await db.select().from(tenants).where(eq(tenants.id, u.tenantId)).limit(1);
      if (t) {
        await sql.unsafe(`DROP SCHEMA IF EXISTS "${t.schemaName}" CASCADE`);
        await db.delete(users).where(eq(users.email, email));
        await db.delete(tenants).where(eq(tenants.id, t.id));
      }
    }
  });

  it('register with duplicate email returns 409 EMAIL_TAKEN', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        businessName: 'Otro',
        email: OWNER_EMAIL,
        password: PASSWORD,
        firstName: 'x',
        lastName: 'x',
      },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('EMAIL_TAKEN');
  });
});

describe('Multi-tenant security', () => {
  it('cross-tenant: accessing another tenant route with own JWT returns 403', async () => {
    const fakeUUID = '00000000-0000-0000-0000-000000000001';
    const res = await authReq('GET', `/api/v1/${fakeUUID}/employees`);
    expect([403, 404]).toContain(res.statusCode);
  });

  it('no token → 401 on protected routes', async () => {
    const res = await app.inject({
      method: 'GET',
      url: tenantUrl('/employees'),
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('Session and tokens', () => {
  function refreshCookieOf(res: { cookies: { name: string; value: string }[] }): string {
    const cookie = res.cookies.find((c) => c.name === 'refresh_token');
    expect(cookie).toBeDefined();
    return cookie!.value;
  }

  async function loginPair() {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: OWNER_EMAIL, password: PASSWORD },
    });
    const { accessToken } = res.json().data as { accessToken: string };
    return { accessToken, refreshToken: refreshCookieOf(res) };
  }

  function refreshWithCookie(rt: string) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: `refresh_token=${rt}` },
    });
  }

  it('refresh via cookie rotates token: old one stops working', async () => {
    const { refreshToken: rt } = await loginPair();

    const first = await refreshWithCookie(rt);
    expect(first.statusCode).toBe(200);
    expect(first.json().data.accessToken).toBeTypeOf('string');
    const rotated = refreshCookieOf(first);
    expect(rotated).not.toBe(rt);

    const reuse = await refreshWithCookie(rt);
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().code).toBe('INVALID_REFRESH');

    // Reusar un token ya rotado revoca la familia completa: el rotado también muere.
    const familyDead = await refreshWithCookie(rotated);
    expect(familyDead.statusCode).toBe(401);
  });

  it('refresh accepts legacy body fallback', async () => {
    const { refreshToken: rt } = await loginPair();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: rt },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.accessToken).toBeTypeOf('string');
  });

  it('logout invalidates refresh token and clears the cookie', async () => {
    const { refreshToken: rt } = await loginPair();

    const out = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: `refresh_token=${rt}` },
    });
    expect(out.statusCode).toBe(200);
    const cleared = out.cookies.find((c) => c.name === 'refresh_token');
    expect(cleared?.value).toBe('');

    const after = await refreshWithCookie(rt);
    expect(after.statusCode).toBe(401);
  });

  it('expired access token is rejected', async () => {
    const expired = app.jwt.sign(
      { userId: 'x', tenantId: 'y', role: 'owner', emailVerified: true },
      { expiresIn: '-1s' },
    );
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${expired}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it('deactivated user loses access even with valid token', async () => {
    const { accessToken } = await loginPair();

    const [owner] = await db.select().from(users).where(eq(users.email, OWNER_EMAIL)).limit(1);
    await db.update(users).set({ active: false }).where(eq(users.id, owner!.id));
    invalidateUserActiveCache(owner!.id);

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('USER_INACTIVE');

    await db.update(users).set({ active: true }).where(eq(users.id, owner!.id));
    invalidateUserActiveCache(owner!.id);
  });

  it('user without verified email can still access dashboard (verification not enforced)', async () => {
    const unverifiedEmail = `unverified_${Date.now()}@test.com`;
    const passwordHash = await hashPassword(PASSWORD);
    await db.insert(users).values({
      tenantId,
      email: unverifiedEmail,
      passwordHash,
      role: 'owner',
      firstName: 'No',
      lastName: 'Verified',
      active: true,
      emailVerified: false,
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: unverifiedEmail, password: PASSWORD },
    });
    expect(loginRes.statusCode).toBe(200);
    const unverifiedToken = loginRes.json().data.accessToken;

    const res = await app.inject({
      method: 'GET',
      url: tenantUrl('/employees'),
      headers: { authorization: `Bearer ${unverifiedToken}` },
    });
    // Email verification is no longer enforced: access is granted.
    expect(res.statusCode).toBe(200);

    await db.delete(users).where(eq(users.email, unverifiedEmail));
  });
});

describe('Cash register', () => {
  it('cannot record a payment if cash register is not open', async () => {
    const appt = await authReq('POST', tenantUrl('/appointments'), {
      treatmentId,
      employeeId,
      room: 1,
      datetime: '2030-01-10T09:00:00.000Z',
    });
    expect(appt.statusCode).toBe(200);
    const appointmentId = appt.json().data.id;

    const payment = await authReq('PATCH', tenantUrl(`/appointments/${appointmentId}/payment`), {
      amount: 5000,
      method: 'cash',
    });
    expect(payment.statusCode).toBe(409);
    expect(payment.json().code).toBe('CASH_REGISTER_CLOSED');
  });
});

describe('Packages', () => {
  it('cannot use a session from an exhausted package', async () => {
    const pkg = await authReq('POST', tenantUrl('/packages'), {
      clientId,
      treatmentIds: [treatmentId],
      totalSessions: 1,
      totalPrice: 5000,
      paymentMode: 'per_session',
    });
    expect(pkg.statusCode).toBe(200);
    const packageId = pkg.json().data.id;

    const use1 = await authReq('POST', tenantUrl(`/packages/${packageId}/use`), { treatmentId });
    expect(use1.statusCode).toBe(200);
    expect(use1.json().data.completed).toBe(true);

    const use2 = await authReq('POST', tenantUrl(`/packages/${packageId}/use`), { treatmentId });
    expect(use2.statusCode).toBe(409);
    expect(use2.json().code).toBe('PACKAGE_EXHAUSTED');
  });
});

describe('Appointments', () => {
  it('cannot create an appointment in an already occupied room/time slot', async () => {
    const base = {
      treatmentId,
      employeeId,
      room: 3,
      datetime: '2030-02-01T10:00:00.000Z',
      durationMinutes: 60,
    };
    const first = await authReq('POST', tenantUrl('/appointments'), base);
    expect(first.statusCode).toBe(200);

    const overlapping = await authReq('POST', tenantUrl('/appointments'), {
      ...base,
      datetime: '2030-02-01T10:30:00.000Z',
    });
    expect(overlapping.statusCode).toBe(409);
    expect(overlapping.json().code).toBe('APPOINTMENT_OVERLAP');

    const differentRoom = await authReq('POST', tenantUrl('/appointments'), { ...base, room: 4 });
    expect(differentRoom.statusCode).toBe(200);
  });
});
