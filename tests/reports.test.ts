import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAll, db, getTenantPool, sql } from '../src/db/index.js';
import { tenants, users } from '../src/db/global/schema.js';
import {
  appointmentPayments,
  appointments,
  productSales,
  products,
} from '../src/db/tenant/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import { buildApp } from '../src/server.js';

const SLUG = 'reportstest';
const OWNER_EMAIL = 'owner@reportstest.com';
const PASSWORD = 'Test1234!';

let app: FastifyInstance;
let token: string;
let tenantId: string;
let schemaName: string;
let employeeId: string;
let treatmentId: string;
let clientA: string;
let clientB: string;

function tenantUrl(path: string): string {
  return `/api/v1/${tenantId}${path}`;
}
function authReq(method: 'GET' | 'POST', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

// Fechas relativas a hoy (dentro del rango de 30 días del test).
function daysAgo(n: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(10, 0, 0, 0);
  return d;
}
function inDays(n: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(10, 0, 0, 0);
  return d;
}
function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));

  app = await buildApp();
  await app.ready();

  const tenant = await createTenantSchema({ slug: SLUG, name: 'Reports Test', failIfExists: false });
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

  employeeId = (await authReq('POST', tenantUrl('/employees'), {
    firstName: 'Ana',
    lastName: 'Prof',
  })).json().data.id;
  treatmentId = (await authReq('POST', tenantUrl('/treatments'), {
    name: 'Limpieza',
    price: 8000,
    durationMinutes: 60,
  })).json().data.id;
  clientA = (await authReq('POST', tenantUrl('/clients'), { firstName: 'Ana', lastName: 'A' })).json()
    .data.id;
  clientB = (await authReq('POST', tenantUrl('/clients'), { firstName: 'Beto', lastName: 'B' })).json()
    .data.id;

  const tdb = getTenantPool(schemaName).db;

  // A: presente hoy (con seña pagada) + ausente ayer.
  const [aToday] = await tdb
    .insert(appointments)
    .values({
      clientId: clientA,
      treatmentId,
      employeeId,
      room: 1,
      datetime: daysAgo(0),
      durationMinutes: 60,
      attendance: 'present',
      price: '10000',
      amountPaid: '10000',
      paymentStatus: 'paid',
      depositStatus: 'paid',
      depositAmount: '3000',
    })
    .returning({ id: appointments.id });
  await tdb.insert(appointments).values({
    clientId: clientA,
    treatmentId,
    employeeId,
    room: 1,
    datetime: daysAgo(1),
    durationMinutes: 60,
    attendance: 'absent',
    price: '6000',
  });

  // B: presente hace 3 días + un turno futuro (reagendado).
  const [bPast] = await tdb
    .insert(appointments)
    .values({
      clientId: clientB,
      treatmentId,
      employeeId,
      room: 1,
      datetime: daysAgo(3),
      durationMinutes: 60,
      attendance: 'present',
      price: '8000',
      amountPaid: '8000',
      paymentStatus: 'paid',
    })
    .returning({ id: appointments.id });
  await tdb.insert(appointments).values({
    clientId: clientB,
    treatmentId,
    employeeId,
    room: 1,
    datetime: inDays(5),
    durationMinutes: 60,
    attendance: 'expected',
    price: '8000',
  });

  // Pagos de los turnos presentes.
  await tdb.insert(appointmentPayments).values([
    { appointmentId: aToday!.id, amount: '10000', method: 'mercadopago' },
    { appointmentId: bPast!.id, amount: '8000', method: 'cash' },
  ]);

  // Una venta de producto (base caja) para el desglose de ingresos.
  const [prod] = await tdb
    .insert(products)
    .values({ name: 'Crema', price: '1500', stock: 10 })
    .returning({ id: products.id });
  await tdb.insert(productSales).values({
    clientId: clientB,
    productId: prod!.id,
    quantity: 2,
    unitPrice: '1500',
    paymentMethod: 'cash',
    paymentStatus: 'paid',
    amountPaid: '3000',
  });
});

afterAll(async () => {
  await app.close();
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));
  await closeAll();
});

const from = isoDate(daysAgo(30));
const to = isoDate(daysAgo(0));
const rangeQs = `?from=${from}&to=${to}`;

describe('GET /reports/summary', () => {
  it('agrega KPIs del período con ingresos, no-show y clientes nuevos', async () => {
    const res = await authReq('GET', tenantUrl(`/reports/summary${rangeQs}`));
    expect(res.statusCode).toBe(200);
    const d = res.json().data;

    expect(d.current.attended).toBe(2);
    expect(d.current.noShows).toBe(1);
    // Ingresos = pagos de turnos (10000 + 8000) + venta (2 * 1500) = 21000.
    expect(Number(d.current.revenue)).toBe(21000);
    expect(Number(d.current.appointmentRevenue)).toBe(18000);
    expect(Number(d.current.salesRevenue)).toBe(3000);
    // Ticket promedio = ingresos de servicios atendidos (10000 + 8000) / 2.
    expect(Number(d.current.avgTicket)).toBe(9000);
    // No-show rate = 1 / (2 + 1) ≈ 33.3.
    expect(d.current.noShowRate).toBeCloseTo(33.3, 1);
    expect(d.current.newClients).toBe(2);
    expect(d.current.uniqueClients).toBe(2);
  });

  it('desglosa métodos de pago y cobranza', async () => {
    const res = await authReq('GET', tenantUrl(`/reports/summary${rangeQs}`));
    const d = res.json().data;

    const byMethod = Object.fromEntries(
      d.paymentMethods.map((m: { method: string; total: string }) => [m.method, Number(m.total)]),
    );
    expect(byMethod.mercadopago).toBe(10000);
    expect(byMethod.cash).toBe(11000); // 8000 turno + 3000 venta

    expect(Number(d.collection.billed)).toBe(18000);
    expect(Number(d.collection.collected)).toBe(18000);
    expect(d.collection.rate).toBe(100);
  });

  it('mide la efectividad de la seña (no-show con vs sin seña)', async () => {
    const res = await authReq('GET', tenantUrl(`/reports/summary${rangeQs}`));
    const d = res.json().data;
    // Concluidos: A hoy (seña, present), A ayer (sin seña, absent), B (sin seña, present).
    expect(d.deposit.withDeposit).toBe(1);
    expect(d.deposit.withDepositNoShowRate).toBe(0);
    expect(d.deposit.withoutDeposit).toBe(2);
    expect(d.deposit.withoutDepositNoShowRate).toBe(50);
  });
});

describe('GET /reports/timeseries', () => {
  it('devuelve conteos e ingresos por día', async () => {
    const res = await authReq('GET', tenantUrl(`/reports/timeseries${rangeQs}`));
    expect(res.statusCode).toBe(200);
    const rows = res.json().data as { present: number; absent: number }[];
    const totalPresent = rows.reduce((s, r) => s + r.present, 0);
    const totalAbsent = rows.reduce((s, r) => s + r.absent, 0);
    expect(totalPresent).toBe(2);
    expect(totalAbsent).toBe(1);
  });
});

describe('GET /reports/demand', () => {
  it('devuelve celdas día×hora de turnos no cancelados', async () => {
    const res = await authReq('GET', tenantUrl(`/reports/demand${rangeQs}`));
    expect(res.statusCode).toBe(200);
    const cells = res.json().data as { hour: number; count: number }[];
    const total = cells.reduce((s, c) => s + c.count, 0);
    // 3 turnos en rango (A hoy, A ayer, B hace 3 días); el futuro queda fuera.
    expect(total).toBe(3);
    expect(cells.every((c) => c.hour === 10)).toBe(true);
  });
});

describe('GET /reports/retention', () => {
  it('calcula reagendado y clientes en riesgo', async () => {
    const res = await authReq('GET', tenantUrl(`/reports/retention${rangeQs}`));
    expect(res.statusCode).toBe(200);
    const d = res.json().data;
    // Atendidos: A y B. B tiene turno futuro → reagendado. A no → en riesgo.
    expect(d.rebooking.attended).toBe(2);
    expect(d.rebooking.rebooked).toBe(1);
    expect(d.rebooking.rate).toBe(50);
    expect(d.atRisk.map((c: { clientId: string }) => c.clientId)).toContain(clientA);
    expect(d.atRisk.map((c: { clientId: string }) => c.clientId)).not.toContain(clientB);
  });
});
