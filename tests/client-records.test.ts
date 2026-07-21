import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAll, db, sql } from '../src/db/index.js';
import { tenants, users } from '../src/db/global/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import { buildApp } from '../src/server.js';

const SLUG = 'testrecords';
const OWNER_EMAIL = 'owner@testrecords.com';
const PASSWORD = 'Test1234!';

let app: FastifyInstance;
let token: string;
let tenantId: string;
let clientId: string;

function tenantUrl(path: string): string {
  return `/api/v1/${tenantId}${path}`;
}

function authReq(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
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

  const tenant = await createTenantSchema({ slug: SLUG, name: 'Test Records', failIfExists: false });
  tenantId = tenant.id;

  await db.insert(users).values({
    tenantId: tenant.id,
    email: OWNER_EMAIL,
    passwordHash: await hashPassword(PASSWORD),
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
  token = loginRes.json().data.accessToken;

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

describe('Client records — template', () => {
  it('lists specialty presets', async () => {
    const res = await authReq('GET', tenantUrl('/client-records/presets'));
    expect(res.statusCode).toBe(200);
    const presets = res.json().data as { key: string }[];
    expect(presets.map((p) => p.key)).toContain('laser');
  });

  it('starts with no active template', async () => {
    const res = await authReq('GET', tenantUrl('/client-records/template'));
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toBeNull();
  });

  it('applies a preset as the active template', async () => {
    const res = await authReq('POST', tenantUrl('/client-records/template/from-preset'), {
      presetKey: 'laser',
    });
    expect(res.statusCode).toBe(200);
    const tpl = res.json().data;
    expect(tpl.sourcePreset).toBe('laser');
    expect(tpl.schema.sections.length).toBeGreaterThan(0);
  });

  it('rejects an unknown preset', async () => {
    const res = await authReq('POST', tenantUrl('/client-records/template/from-preset'), {
      presetKey: 'nope',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('PRESET_NOT_FOUND');
  });

  it('replaces the template in place, bumping the version', async () => {
    const before = (await authReq('GET', tenantUrl('/client-records/template'))).json().data;
    const res = await authReq('PUT', tenantUrl('/client-records/template'), {
      name: 'Custom',
      schema: {
        sections: [
          {
            key: 'health',
            label: 'Salud',
            fields: [
              { key: 'allergies', label: 'Alergias', type: 'textarea', required: true },
              { key: 'phototype', label: 'Fototipo', type: 'select', options: ['I', 'II', 'III'] },
              { key: 'age', label: 'Edad', type: 'number' },
            ],
          },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const tpl = res.json().data;
    expect(tpl.name).toBe('Custom');
    expect(tpl.id).toBe(before.id); // mismo registro → no orfana las fichas
    expect(tpl.version).toBe(before.version + 1);
  });

  it('rejects a template with duplicate field keys', async () => {
    const res = await authReq('PUT', tenantUrl('/client-records/template'), {
      name: 'Dup',
      schema: {
        sections: [
          {
            key: 's',
            label: 'S',
            fields: [
              { key: 'x', label: 'A', type: 'text' },
              { key: 'x', label: 'B', type: 'text' },
            ],
          },
        ],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('DUPLICATE_FIELD_KEY');
  });
});

describe('Client records — per-client answers', () => {
  it('returns the active template and empty data before any save', async () => {
    const res = await authReq('GET', tenantUrl(`/clients/${clientId}/record`));
    expect(res.statusCode).toBe(200);
    const body = res.json().data;
    expect(body.template.name).toBe('Custom');
    expect(body.data).toEqual({});
  });

  it('rejects a missing required field', async () => {
    const res = await authReq('PUT', tenantUrl(`/clients/${clientId}/record`), {
      data: { phototype: 'I' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('RECORD_FIELD_REQUIRED');
  });

  it('rejects a select value outside the options', async () => {
    const res = await authReq('PUT', tenantUrl(`/clients/${clientId}/record`), {
      data: { allergies: 'Ninguna', phototype: 'ZZ' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('RECORD_FIELD_INVALID');
  });

  it('rejects a non-numeric number field', async () => {
    const res = await authReq('PUT', tenantUrl(`/clients/${clientId}/record`), {
      data: { allergies: 'Ninguna', age: 'treinta' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('RECORD_FIELD_INVALID');
  });

  it('saves and reads back valid answers', async () => {
    const save = await authReq('PUT', tenantUrl(`/clients/${clientId}/record`), {
      data: { allergies: 'Polen', phototype: 'II', age: 30 },
    });
    expect(save.statusCode).toBe(200);
    expect(save.json().data.data).toMatchObject({ allergies: 'Polen', phototype: 'II', age: 30 });

    const read = await authReq('GET', tenantUrl(`/clients/${clientId}/record`));
    expect(read.json().data.data).toMatchObject({ allergies: 'Polen', phototype: 'II', age: 30 });
  });

  it('preserves orphan answers when the template changes', async () => {
    // Guarda una respuesta y luego achica la plantilla: la clave huérfana debe
    // conservarse (no se pierde información ya cargada).
    await authReq('PUT', tenantUrl('/client-records/template'), {
      name: 'Slim',
      schema: {
        sections: [
          { key: 'health', label: 'Salud', fields: [{ key: 'allergies', label: 'Alergias', type: 'textarea' }] },
        ],
      },
    });
    const read = await authReq('GET', tenantUrl(`/clients/${clientId}/record`));
    // phototype/age ya no están en la plantilla pero siguen en los datos.
    expect(read.json().data.data).toMatchObject({ phototype: 'II', age: 30 });
  });

  it('404 for an unknown client', async () => {
    const res = await authReq(
      'GET',
      tenantUrl('/clients/00000000-0000-0000-0000-000000000000/record'),
    );
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('CLIENT_NOT_FOUND');
  });
});
