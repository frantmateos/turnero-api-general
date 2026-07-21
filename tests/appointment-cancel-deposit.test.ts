import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAll, db, getTenantPool, sql } from '../src/db/index.js';
import { tenants, users } from '../src/db/global/schema.js';
import { appointmentDeposits, appointmentPayments, appointments } from '../src/db/tenant/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import { buildApp } from '../src/server.js';

// Cancelación de turnos con seña cobrada: rutas que NO tocan MercadoPago
// (retener/soft-cancel y el guard de decisión requerida). El reembolso real
// contra MP se valida en el spike de sandbox.

const SLUG = 'canceldeposit';
const OWNER_EMAIL = 'owner@canceldeposit.com';
const PASSWORD = 'Test1234!';

let app: FastifyInstance;
let token: string;
let tenantId: string;
let schemaName: string;
let treatmentId: string;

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

// Simula una seña cobrada: inserta un appointment_deposit aprobado + el
// appointment_payment (ingreso) y actualiza el turno como lo haría markApproved.
async function seedPaidDeposit(appointmentId: string, amount = '5000'): Promise<string> {
  const tdb = getTenantPool(schemaName).db;
  const [dep] = await tdb
    .insert(appointmentDeposits)
    .values({ appointmentId, provider: 'mercadopago', amount, status: 'approved', mpPaymentId: '999' })
    .returning({ id: appointmentDeposits.id });
  await tdb
    .insert(appointmentPayments)
    .values({ appointmentId, amount, method: 'mercadopago', notes: 'Seña' });
  await tdb
    .update(appointments)
    .set({ depositStatus: 'paid', amountPaid: amount })
    .where(eq(appointments.id, appointmentId));
  return dep!.id;
}

async function createAppointment(datetime: string): Promise<string> {
  const res = await authReq('POST', tenantUrl('/appointments'), { treatmentId, room: 1, datetime });
  expect(res.statusCode).toBe(200);
  return res.json().data.id;
}

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));

  app = await buildApp();
  await app.ready();

  const tenant = await createTenantSchema({ slug: SLUG, name: 'Cancel Deposit', failIfExists: false });
  tenantId = tenant.id;
  schemaName = tenant.schemaName;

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

  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: OWNER_EMAIL, password: PASSWORD },
  });
  token = login.json().data.accessToken;

  const trat = await authReq('POST', tenantUrl('/treatments'), {
    name: 'Depilación',
    durationMinutes: 30,
    price: 10000,
  });
  treatmentId = trat.json().data.id;
});

afterAll(async () => {
  await app?.close();
  await closeAll();
});

describe('DELETE /appointments/:id con seña cobrada', () => {
  it('sin ?deposit responde 409 DEPOSIT_DECISION_REQUIRED', async () => {
    const id = await createAppointment('2030-02-01T12:00:00.000Z');
    await seedPaidDeposit(id);

    const res = await authReq('DELETE', tenantUrl(`/appointments/${id}`));
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('DEPOSIT_DECISION_REQUIRED');

    // El turno sigue vivo (no se tocó).
    const tdb = getTenantPool(schemaName).db;
    const [row] = await tdb.select().from(appointments).where(eq(appointments.id, id));
    expect(row?.cancelledAt).toBeNull();
  });

  it('?deposit=retain hace soft-cancel: conserva el ingreso, saca de la agenda y libera el cupo', async () => {
    const dt = '2030-02-02T12:00:00.000Z';
    const id = await createAppointment(dt);
    await seedPaidDeposit(id);

    const res = await authReq('DELETE', tenantUrl(`/appointments/${id}?deposit=retain`));
    expect(res.statusCode).toBe(204);

    const tdb = getTenantPool(schemaName).db;
    // Marcado como cancelado, no borrado.
    const [row] = await tdb.select().from(appointments).where(eq(appointments.id, id));
    expect(row?.cancelledAt).not.toBeNull();
    // El ingreso de la seña se conserva.
    const pays = await tdb
      .select()
      .from(appointmentPayments)
      .where(eq(appointmentPayments.appointmentId, id));
    expect(pays.length).toBe(1);

    // No aparece en la agenda del día.
    const list = await authReq('GET', tenantUrl('/appointments?date=2030-02-02'));
    expect(list.json().data.some((a: { id: string }) => a.id === id)).toBe(false);

    // El cupo quedó libre: se puede crear otro turno en el mismo box y horario.
    const again = await authReq('POST', tenantUrl('/appointments'), {
      treatmentId,
      room: 1,
      datetime: dt,
    });
    expect(again.statusCode).toBe(200);
  });

  it('?deposit=retain es idempotente sobre un turno ya cancelado', async () => {
    const id = await createAppointment('2030-02-03T12:00:00.000Z');
    await seedPaidDeposit(id);
    const first = await authReq('DELETE', tenantUrl(`/appointments/${id}?deposit=retain`));
    expect(first.statusCode).toBe(204);
    const second = await authReq('DELETE', tenantUrl(`/appointments/${id}?deposit=retain`));
    expect(second.statusCode).toBe(204);
  });
});
