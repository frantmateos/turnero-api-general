import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAll, db, sql } from '../src/db/index.js';
import { tenants, users } from '../src/db/global/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { UNLOCK_HEADER } from '../src/lib/section-lock.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import { invalidateTenantCache } from '../src/lib/tenant.js';
import { buildApp } from '../src/server.js';

const SLUG = 'locktest';
const OWNER_EMAIL = 'owner@locktest.com';
const PASSWORD = 'Test1234!';
const SECTION_PASSWORD = '4321';

let app: FastifyInstance;
let token: string;
let tenantId: string;

function tenantUrl(path: string): string {
  return `/api/v1/${tenantId}${path}`;
}

function authReq(
  method: 'GET' | 'POST',
  url: string,
  opts: { payload?: unknown; unlockToken?: string } = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(opts.unlockToken ? { [UNLOCK_HEADER]: opts.unlockToken } : {}),
    },
    ...(opts.payload !== undefined ? { payload: opts.payload as object } : {}),
  });
}

// La contraseña se carga a mano en la DB (no hay UI): el test hace lo mismo.
async function setSectionPassword(value: string | null): Promise<void> {
  await db.update(tenants).set({ reportsPassword: value }).where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId); // el tenant está cacheado 60s
}

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));

  app = await buildApp();
  await app.ready();

  const tenant = await createTenantSchema({ slug: SLUG, name: 'Lock Test', failIfExists: false });
  tenantId = tenant.id;

  await db.insert(users).values({
    tenantId: tenant.id,
    email: OWNER_EMAIL,
    passwordHash: await hashPassword(PASSWORD),
    role: 'owner',
    firstName: 'Owner',
    lastName: 'Lock',
    active: true,
    emailVerified: true,
  });

  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: OWNER_EMAIL, password: PASSWORD },
  });
  token = login.json().data.accessToken;
});

afterAll(async () => {
  await app.close();
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));
  await closeAll();
});

describe('sin contraseña cargada (default)', () => {
  it('la sección no está bloqueada y los reportes responden normal', async () => {
    await setSectionPassword(null);

    const status = await authReq('GET', tenantUrl('/reports/lock-status'));
    expect(status.json().data.locked).toBe(false);

    const summary = await authReq('GET', tenantUrl('/reports/summary'));
    expect(summary.statusCode).toBe(200);

    const caja = await authReq('GET', tenantUrl('/cash-register/history'));
    expect(caja.statusCode).toBe(200);
  });
});

describe('con contraseña cargada', () => {
  beforeAll(async () => {
    // Sin caja abierta el estado viene con summary null igual que bloqueado:
    // hay que abrirla para que el test distinga un caso del otro.
    await authReq('POST', tenantUrl('/cash-register/open'), {
      payload: { openingBalance: 1000 },
    });
    await setSectionPassword(SECTION_PASSWORD);
  });

  it('reporta la sección como bloqueada', async () => {
    const res = await authReq('GET', tenantUrl('/reports/lock-status'));
    expect(res.json().data.locked).toBe(true);
  });

  it('rechaza los reportes sin token de desbloqueo', async () => {
    const res = await authReq('GET', tenantUrl('/reports/summary'));
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('SECTION_LOCKED');
  });

  it('rechaza el historial de caja sin token de desbloqueo', async () => {
    const res = await authReq('GET', tenantUrl('/cash-register/history'));
    expect(res.statusCode).toBe(403);
  });

  it('devuelve el estado de caja sin los totales', async () => {
    const res = await authReq('GET', tenantUrl('/cash-register/today'));
    expect(res.statusCode).toBe(200);
    // El detalle operativo sigue disponible; el agregado no.
    expect(res.json().data.summary).toBeNull();
    expect(res.json().data).toHaveProperty('feed');
  });

  it('rechaza la contraseña incorrecta', async () => {
    const res = await authReq('POST', tenantUrl('/reports/unlock'), {
      payload: { password: 'incorrecta' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('INVALID_SECTION_PASSWORD');
  });

  it('con la contraseña correcta devuelve un token que abre la sección', async () => {
    const unlock = await authReq('POST', tenantUrl('/reports/unlock'), {
      payload: { password: SECTION_PASSWORD },
    });
    expect(unlock.statusCode).toBe(200);
    const unlockToken = unlock.json().data.token as string;

    const summary = await authReq('GET', tenantUrl('/reports/summary'), { unlockToken });
    expect(summary.statusCode).toBe(200);

    const history = await authReq('GET', tenantUrl('/cash-register/history'), { unlockToken });
    expect(history.statusCode).toBe(200);

    const caja = await authReq('GET', tenantUrl('/cash-register/today'), { unlockToken });
    expect(caja.json().data.summary).not.toBeNull();
  });

  it('ignora un token de desbloqueo inventado', async () => {
    const res = await authReq('GET', tenantUrl('/reports/summary'), {
      unlockToken: 'no.es.un.token',
    });
    expect(res.statusCode).toBe(403);
  });

  it('el token de desbloqueo no sirve como token de sesión', async () => {
    const unlock = await authReq('POST', tenantUrl('/reports/unlock'), {
      payload: { password: SECTION_PASSWORD },
    });
    const unlockToken = unlock.json().data.token as string;

    const res = await app.inject({
      method: 'GET',
      url: tenantUrl('/reports/lock-status'),
      headers: { authorization: `Bearer ${unlockToken}` },
    });
    expect(res.statusCode).toBe(401);
  });
});
