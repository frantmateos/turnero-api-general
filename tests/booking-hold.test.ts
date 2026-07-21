import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAll, db, getTenantPool, sql } from '../src/db/index.js';
import { tenants, users } from '../src/db/global/schema.js';
import { appointmentDeposits, appointments, treatments } from '../src/db/tenant/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import * as depositsRepo from '../src/modules/deposits/repository.js';
import { expire } from '../src/modules/deposits/service.js';

// Máquina de estados del HOLD de pay-to-book (sin MercadoPago): el pago confirma
// el turno (payment_pending → approved) y el vencimiento libera el cupo.

const SLUG = 'holdtest';
const OWNER_EMAIL = 'owner@holdtest.com';
const noopLog = {
  info() {},
  warn() {},
  error() {},
  debug() {},
} as unknown as FastifyBaseLogger;

let schemaName: string;
let treatmentId: string;

async function seedTreatment(): Promise<string> {
  const tdb = getTenantPool(schemaName).db;
  const [t] = await tdb
    .insert(treatments)
    .values({ name: 'Láser', durationMinutes: 30, price: '10000' })
    .returning({ id: treatments.id });
  return t!.id;
}

// Inserta un HOLD (turno payment_pending, sin pagar) + su seña pendiente.
async function seedHold(datetime: string): Promise<{ appointmentId: string; depositId: string }> {
  const tdb = getTenantPool(schemaName).db;
  const [appt] = await tdb
    .insert(appointments)
    .values({
      treatmentId,
      room: 1,
      datetime: new Date(datetime),
      durationMinutes: 30,
      price: '10000',
      bookingStatus: 'payment_pending',
      source: 'self_booking',
    })
    .returning({ id: appointments.id });
  const [dep] = await tdb
    .insert(appointmentDeposits)
    .values({
      appointmentId: appt!.id,
      provider: 'mercadopago',
      amount: '3000',
      status: 'pending',
      externalReference: `ref-${appt!.id}`,
    })
    .returning({ id: appointmentDeposits.id });
  return { appointmentId: appt!.id, depositId: dep!.id };
}

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));

  const tenant = await createTenantSchema({ slug: SLUG, name: 'Hold Test', failIfExists: false });
  schemaName = tenant.schemaName;
  await db.insert(users).values({
    tenantId: tenant.id,
    email: OWNER_EMAIL,
    passwordHash: await hashPassword('Test1234!'),
    role: 'owner',
    firstName: 'O',
    lastName: 'T',
    active: true,
    emailVerified: true,
  });
  treatmentId = await seedTreatment();
});

afterAll(async () => {
  await closeAll();
});

describe('HOLD de pay-to-book', () => {
  it('el pago confirma el turno: payment_pending → approved + seña pagada', async () => {
    const tdb = getTenantPool(schemaName).db;
    const { appointmentId, depositId } = await seedHold('2030-03-01T12:00:00.000Z');

    const applied = await depositsRepo.markApprovedAtomic(tdb, {
      depositId,
      appointmentId,
      amount: '3000',
      method: 'mercadopago',
      mpPaymentId: '123',
    });
    expect(applied).toBe(true);

    const [appt] = await tdb.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(appt?.bookingStatus).toBe('approved');
    expect(appt?.depositStatus).toBe('paid');
  });

  it('el vencimiento libera el HOLD: borra el turno no pagado', async () => {
    const tdb = getTenantPool(schemaName).db;
    const { appointmentId, depositId } = await seedHold('2030-03-02T12:00:00.000Z');
    const deposit = await depositsRepo.findById(tdb, depositId);
    expect(deposit).not.toBeNull();

    await expire(tdb, deposit!, noopLog);

    const [appt] = await tdb.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(appt).toBeUndefined(); // el turno se borró (cupo liberado)
  });

  it('expirar una seña de un turno confirmado NO borra el turno (solo expira el link)', async () => {
    const tdb = getTenantPool(schemaName).db;
    // Turno normal (approved) con una seña pendiente vencida.
    const [appt] = await tdb
      .insert(appointments)
      .values({
        treatmentId,
        room: 1,
        datetime: new Date('2030-03-03T12:00:00.000Z'),
        durationMinutes: 30,
        price: '10000',
        bookingStatus: 'approved',
      })
      .returning({ id: appointments.id });
    const [dep] = await tdb
      .insert(appointmentDeposits)
      .values({ appointmentId: appt!.id, provider: 'mercadopago', amount: '3000', status: 'pending' })
      .returning({ id: appointmentDeposits.id });

    const deposit = await depositsRepo.findById(tdb, dep!.id);
    await expire(tdb, deposit!, noopLog);

    const [after] = await tdb.select().from(appointments).where(eq(appointments.id, appt!.id));
    expect(after).toBeDefined(); // el turno sigue vivo
    const depAfter = await depositsRepo.findById(tdb, dep!.id);
    expect(depAfter?.status).toBe('expired');
  });
});
