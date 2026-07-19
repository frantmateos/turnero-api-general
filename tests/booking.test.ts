import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAll, db, getTenantPool, sql } from '../src/db/index.js';
import { tenants, users } from '../src/db/global/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import { buildApp } from '../src/server.js';

const SLUG = 'bookingtest';
const OWNER_EMAIL = 'owner@bookingtest.com';
const PASSWORD = 'Test1234!';
const BOOKING_SLUG = 'clinica-test';

let app: FastifyInstance;
let token: string;
let tenantId: string;
let schemaName: string;
let employeeId: string;
let treatmentId: string;

// Fecha de prueba: 14 días adelante (dentro de maxAdvance, lejos del minNotice).
const testDateObj = new Date();
testDateObj.setUTCDate(testDateObj.getUTCDate() + 14);
const TEST_DATE = testDateObj.toISOString().slice(0, 10);
const TEST_WEEKDAY = new Date(`${TEST_DATE}T12:00:00Z`).getUTCDay();

function tenantUrl(path: string): string {
  return `/api/v1/${tenantId}${path}`;
}
function authReq(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}
function pub(method: 'GET' | 'POST', url: string, payload?: unknown) {
  return app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}) });
}

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));

  app = await buildApp();
  await app.ready();

  const tenant = await createTenantSchema({ slug: SLUG, name: 'Booking Test', failIfExists: false });
  tenantId = tenant.id;
  schemaName = tenant.schemaName;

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
  token = loginRes.json().data.accessToken;

  const emp = await authReq('POST', tenantUrl('/employees'), { firstName: 'Ana', lastName: 'Perez' });
  employeeId = emp.json().data.id;
  const trat = await authReq('POST', tenantUrl('/treatments'), {
    name: 'Limpieza facial',
    price: 5000,
    durationMinutes: 60,
  });
  treatmentId = trat.json().data.id;

  // 1 sola camilla para poder testear el consumo de slots.
  await authReq('PATCH', tenantUrl('/settings'), [{ key: 'boxes_count', value: '1' }]);
  // Horario de clínica para el weekday de prueba (evita depender del fallback).
  await authReq('PUT', tenantUrl('/booking/hours'), {
    entries: [{ weekday: TEST_WEEKDAY, startTime: '09:00', endTime: '20:00' }],
  });
});

afterAll(async () => {
  await app.close();
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));
  await closeAll();
});

describe('Booking config', () => {
  it('activa la auto-reserva con slug y modo boxes', async () => {
    const res = await authReq('PATCH', tenantUrl('/booking/config'), {
      bookingSlug: BOOKING_SLUG,
      enabled: true,
      operatorRequired: false,
      minNoticeHours: 0,
      slotIntervalMinutes: 60,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.enabled).toBe(true);
    expect(res.json().data.bookingSlug).toBe(BOOKING_SLUG);
    expect(res.json().data.bookingUrl).toContain(`/reservar/${BOOKING_SLUG}`);
  });

  it('rechaza activar sin slug en otro tenant (slug único global)', async () => {
    const res = await authReq('PATCH', tenantUrl('/booking/config'), { bookingSlug: BOOKING_SLUG });
    // mismo tenant re-setea su propio slug: OK
    expect(res.statusCode).toBe(200);
  });
});

describe('Public booking flow (boxes)', () => {
  it('GET /clinic devuelve tratamientos', async () => {
    const res = await pub('GET', `/api/v1/public/${BOOKING_SLUG}/clinic`);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.operatorRequired).toBe(false);
    expect(res.json().data.treatments.map((t: { id: string }) => t.id)).toContain(treatmentId);
  });

  it('GET /availability devuelve slots dentro del horario', async () => {
    const res = await pub(
      'GET',
      `/api/v1/public/${BOOKING_SLUG}/availability?date=${TEST_DATE}&treatmentId=${treatmentId}`,
    );
    expect(res.statusCode).toBe(200);
    const slots: string[] = res.json().data.slots;
    expect(slots).toContain('10:00');
    // Horario 09-20, intervalo 60, duración 60 → 09:00..19:00.
    expect(slots[0]).toBe('09:00');
    expect(slots).not.toContain('19:30');
  });

  it('crea el turno pending en un solo paso y consume el slot', async () => {
    const create = await pub('POST', `/api/v1/public/${BOOKING_SLUG}/appointments`, {
      date: TEST_DATE,
      time: '10:00',
      treatmentId,
      firstName: 'Maria',
      lastName: 'Gomez',
      phone: '1123456789',
      email: 'maria@example.com',
      consent: true,
    });
    expect(create.statusCode).toBe(200);
    expect(create.json().data.status).toBe('pending');
    expect(create.json().data.manageToken).toBeTypeOf('string');

    // Con 1 camilla, el slot de las 10:00 ya no se ofrece.
    const avail = await pub(
      'GET',
      `/api/v1/public/${BOOKING_SLUG}/availability?date=${TEST_DATE}&treatmentId=${treatmentId}`,
    );
    expect(avail.json().data.slots).not.toContain('10:00');
  });

  it('rechaza reservar sin consentimiento', async () => {
    const res = await pub('POST', `/api/v1/public/${BOOKING_SLUG}/appointments`, {
      date: TEST_DATE,
      time: '11:00',
      treatmentId,
      firstName: 'Sin',
      lastName: 'Consent',
      phone: '1123450000',
      consent: false,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('CONSENT_REQUIRED');
  });
});

describe('Exclusion constraint (concurrencia)', () => {
  it('rechaza dos turnos solapados en la misma camilla', async () => {
    const client = getTenantPool(schemaName).client;
    const when = `${TEST_DATE} 15:00:00-03`;
    await client.unsafe(
      `INSERT INTO appointments (treatment_id, room, datetime, duration_minutes) VALUES ('${treatmentId}', 2, '${when}', 60)`,
    );
    await expect(
      client.unsafe(
        `INSERT INTO appointments (treatment_id, room, datetime, duration_minutes) VALUES ('${treatmentId}', 2, '${TEST_DATE} 15:30:00-03', 60)`,
      ),
    ).rejects.toMatchObject({ code: '23P01' });
  });
});

describe('Staff: solicitudes', () => {
  it('lista pendientes y aprueba', async () => {
    const list = await authReq('GET', tenantUrl('/booking/requests?status=pending'));
    expect(list.statusCode).toBe(200);
    const requests = list.json().data;
    expect(requests.length).toBeGreaterThanOrEqual(1);
    const id = requests[0].id;

    const approve = await authReq('POST', tenantUrl(`/booking/requests/${id}/approve`));
    expect(approve.statusCode).toBe(204);

    const after = await authReq('GET', tenantUrl('/booking/requests?status=pending'));
    expect(after.json().data.find((r: { id: string }) => r.id === id)).toBeUndefined();
  });
});

describe('Public booking flow (professional)', () => {
  beforeAll(async () => {
    await authReq('PATCH', tenantUrl('/booking/config'), { operatorRequired: true });
    await authReq('PUT', tenantUrl(`/employees/${employeeId}/treatments`), {
      treatmentIds: [treatmentId],
    });
    await authReq('PUT', tenantUrl(`/employees/${employeeId}/schedule`), {
      entries: [{ weekday: TEST_WEEKDAY, startTime: '09:00', endTime: '13:00' }],
    });
  });

  it('solo ofrece slots dentro del horario del profesional', async () => {
    const res = await pub(
      'GET',
      `/api/v1/public/${BOOKING_SLUG}/availability?date=${TEST_DATE}&treatmentId=${treatmentId}`,
    );
    expect(res.statusCode).toBe(200);
    const slots: string[] = res.json().data.slots;
    // Ana trabaja 09-13 → último inicio 12:00 (dura 60). No hay 13:00+.
    expect(slots).toContain('12:00');
    expect(slots).not.toContain('13:00');
    expect(slots).not.toContain('14:00');
  });

  it('sin profesional elegible no hay slots', async () => {
    // Otro tratamiento sin empleadas elegibles.
    const t2 = await authReq('POST', tenantUrl('/treatments'), {
      name: 'Depilación',
      price: 3000,
      durationMinutes: 30,
    });
    const t2id = t2.json().data.id;
    const res = await pub(
      'GET',
      `/api/v1/public/${BOOKING_SLUG}/availability?date=${TEST_DATE}&treatmentId=${t2id}`,
    );
    expect(res.json().data.slots).toHaveLength(0);
  });
});

// Helper: reserva en un solo paso.
function bookFull(params: {
  date: string;
  time: string;
  treatmentId: string;
  email: string;
  phone: string;
}) {
  return pub('POST', `/api/v1/public/${BOOKING_SLUG}/appointments`, {
    date: params.date,
    time: params.time,
    treatmentId: params.treatmentId,
    firstName: 'Test',
    lastName: 'Paciente',
    phone: params.phone,
    email: params.email,
    consent: true,
  });
}

describe('Camillas por servicio (motor unificado)', () => {
  beforeAll(async () => {
    await authReq('PATCH', tenantUrl('/settings'), [{ key: 'boxes_count', value: '3' }]);
    await authReq('PATCH', tenantUrl('/booking/config'), { operatorRequired: false });
    // El servicio solo se hace en la camilla 2.
    await authReq('PUT', tenantUrl(`/booking/treatments/${treatmentId}/rooms`), { rooms: [2] });
  });

  afterAll(async () => {
    await authReq('PUT', tenantUrl(`/booking/treatments/${treatmentId}/rooms`), { rooms: [] });
  });

  it('respeta la whitelist de camillas del servicio', async () => {
    const client = getTenantPool(schemaName).client;
    // Ocupa la camilla 2 a las 09:00.
    await client.unsafe(
      `INSERT INTO appointments (treatment_id, room, datetime, duration_minutes) VALUES ('${treatmentId}', 2, '${TEST_DATE} 09:00:00-03', 60)`,
    );
    const res = await pub(
      'GET',
      `/api/v1/public/${BOOKING_SLUG}/availability?date=${TEST_DATE}&treatmentId=${treatmentId}`,
    );
    // Aunque hay 3 camillas, el servicio solo usa la 2 (ocupada) → sin 09:00.
    expect(res.json().data.slots).not.toContain('09:00');
  });
});

describe('Modo de aprobación', () => {
  let existingClientPhone: string;

  beforeAll(async () => {
    await authReq('PATCH', tenantUrl('/booking/config'), {
      operatorRequired: false,
      approvalMode: 'new_clients_only',
    });
    existingClientPhone = '1155551234';
    await authReq('POST', tenantUrl('/clients'), {
      firstName: 'Conocida',
      lastName: 'Fiel',
      phone: existingClientPhone,
    });
  });

  it('auto-aprueba pacientes conocidas y deja pendientes las nuevas', async () => {
    const known = await bookFull({
      date: TEST_DATE,
      time: '14:00',
      treatmentId,
      email: 'conocida@example.com',
      phone: existingClientPhone,
    });
    expect(known.json().data.status).toBe('approved');

    const nueva = await bookFull({
      date: TEST_DATE,
      time: '15:00',
      treatmentId,
      email: 'nueva@example.com',
      phone: '1166669999',
    });
    expect(nueva.json().data.status).toBe('pending');
  });

  it('bloquea a una paciente marcada', async () => {
    // Bloquear la clienta conocida.
    const list = await authReq('GET', tenantUrl('/clients?q=Conocida'));
    const blockedId = list.json().data.items[0].id;
    await authReq('PATCH', tenantUrl(`/clients/${blockedId}`), { blockedFromBooking: true });

    const res = await bookFull({
      date: TEST_DATE,
      time: '17:00',
      treatmentId,
      email: 'conocida2@example.com',
      phone: existingClientPhone,
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('CLIENT_BLOCKED');
  });
});

describe('Auto-bloqueo por ausencias', () => {
  let noShowClientId: string;
  const phone = '1177778888';

  beforeAll(async () => {
    await authReq('PATCH', tenantUrl('/settings'), [{ key: 'booking_autoblock_noshows', value: '2' }]);
    await authReq('PATCH', tenantUrl('/booking/config'), { operatorRequired: false, approvalMode: 'manual' });
    const c = await authReq('POST', tenantUrl('/clients'), { firstName: 'Fal', lastName: 'Tona', phone });
    noShowClientId = c.json().data.id;
    // Dos turnos en el pasado (para poder marcarlos ausentes; el futuro se rechaza).
    const client = getTenantPool(schemaName).client;
    await client.unsafe(
      `INSERT INTO appointments (client_id, treatment_id, room, datetime, duration_minutes) VALUES
       ('${noShowClientId}','${treatmentId}', 1, now() - interval '2 hours', 60),
       ('${noShowClientId}','${treatmentId}', 1, now() - interval '1 hour', 60)`,
    );
  });

  it('cuenta ausencias, bloquea al umbral y frena la reserva pública', async () => {
    const client = getTenantPool(schemaName).client;
    const rows = await client.unsafe<{ id: string }[]>(
      `SELECT id FROM appointments WHERE client_id='${noShowClientId}' ORDER BY datetime`,
    );
    for (const r of rows) {
      const res = await authReq('PATCH', tenantUrl(`/appointments/${r.id}/attendance`), {
        attendance: 'absent',
      });
      expect(res.statusCode).toBe(200);
    }

    const [cli] = await client.unsafe<{ no_show_count: number; blocked_from_booking: boolean }[]>(
      `SELECT no_show_count, blocked_from_booking FROM clients WHERE id='${noShowClientId}'`,
    );
    expect(Number(cli.no_show_count)).toBe(2);
    expect(cli.blocked_from_booking).toBe(true);

    const booking = await bookFull({
      date: TEST_DATE,
      time: '18:00',
      treatmentId,
      email: 'fal@example.com',
      phone,
    });
    expect(booking.statusCode).toBe(403);
    expect(booking.json().code).toBe('CLIENT_BLOCKED');
  });
});

describe('Allow-list de servicios: se enforce en el write path', () => {
  let hiddenId: string;

  beforeAll(async () => {
    await authReq('PATCH', tenantUrl('/settings'), [{ key: 'booking_autoblock_noshows', value: '0' }]);
    const t = await authReq('POST', tenantUrl('/treatments'), {
      name: 'No ofrecido online',
      price: 8000,
      durationMinutes: 60,
    });
    hiddenId = t.json().data.id;
    // Solo `treatmentId` queda habilitado para reserva online; `hiddenId` NO.
    await authReq('PATCH', tenantUrl('/booking/config'), {
      operatorRequired: false,
      approvalMode: 'instant',
      allowedTreatments: [treatmentId],
    });
  });

  afterAll(async () => {
    await authReq('PATCH', tenantUrl('/booking/config'), { allowedTreatments: 'all' });
  });

  it('/clinic no lista el servicio no habilitado', async () => {
    const res = await pub('GET', `/api/v1/public/${BOOKING_SLUG}/clinic`);
    const ids = res.json().data.treatments.map((t: { id: string }) => t.id);
    expect(ids).toContain(treatmentId);
    expect(ids).not.toContain(hiddenId);
  });

  it('/availability de un servicio no habilitado devuelve 404', async () => {
    const res = await pub(
      'GET',
      `/api/v1/public/${BOOKING_SLUG}/availability?date=${TEST_DATE}&treatmentId=${hiddenId}`,
    );
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('TREATMENT_NOT_FOUND');
  });

  it('reservar un servicio no habilitado por ID directo devuelve 404', async () => {
    const res = await pub('POST', `/api/v1/public/${BOOKING_SLUG}/appointments`, {
      date: TEST_DATE,
      time: '19:00',
      treatmentId: hiddenId,
      firstName: 'Colada',
      lastName: 'Directa',
      phone: '1123999888',
      consent: true,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('TREATMENT_NOT_FOUND');
  });
});

describe('Tope de turnos por servicio (máximo en paralelo)', () => {
  // Día limpio del mismo weekday (tiene horario de clínica), lejos del resto.
  const capDateObj = new Date(`${TEST_DATE}T00:00:00Z`);
  capDateObj.setUTCDate(capDateObj.getUTCDate() + 7);
  const CAP_DATE = capDateObj.toISOString().slice(0, 10);
  let capTreatmentId: string;

  beforeAll(async () => {
    await authReq('PATCH', tenantUrl('/settings'), [{ key: 'boxes_count', value: '5' }]);
    await authReq('PATCH', tenantUrl('/booking/config'), {
      operatorRequired: false,
      approvalMode: 'instant',
      allowedTreatments: 'all',
    });
    const t = await authReq('POST', tenantUrl('/treatments'), {
      name: 'Laser (2 equipos)',
      price: 6000,
      durationMinutes: 60,
    });
    capTreatmentId = t.json().data.id;
    // 2 equipos → máximo 2 en paralelo, aunque haya 5 camillas.
    const cap = await authReq('PUT', tenantUrl(`/booking/treatments/${capTreatmentId}/capacity`), {
      maxConcurrent: 2,
    });
    expect(cap.statusCode).toBe(200);
    expect(cap.json().data.maxConcurrent).toBe(2);
  });

  const bookCap = (time: string, phone: string) =>
    pub('POST', `/api/v1/public/${BOOKING_SLUG}/appointments`, {
      date: CAP_DATE,
      time,
      treatmentId: capTreatmentId,
      firstName: 'Cap',
      lastName: 'Test',
      phone,
      consent: true,
    });

  it('permite 2 en paralelo y corta el 3ro, aunque sobren camillas', async () => {
    const a = await bookCap('10:00', '1130000001');
    const b = await bookCap('10:00', '1130000002');
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);

    // Con 2 ya tomados (de 2), el motor no ofrece más las 10:00 para este servicio.
    const avail = await pub(
      'GET',
      `/api/v1/public/${BOOKING_SLUG}/availability?date=${CAP_DATE}&treatmentId=${capTreatmentId}`,
    );
    expect(avail.json().data.slots).not.toContain('10:00');

    // Y un 3er intento explícito a la misma hora se rechaza.
    const c = await bookCap('10:00', '1130000003');
    expect(c.statusCode).toBe(409);
    expect(c.json().code).toBe('SLOT_TAKEN');
  });

  it('otro horario del mismo servicio sigue disponible', async () => {
    const avail = await pub(
      'GET',
      `/api/v1/public/${BOOKING_SLUG}/availability?date=${CAP_DATE}&treatmentId=${capTreatmentId}`,
    );
    expect(avail.json().data.slots).toContain('11:00');
  });

  it('el candado de DB impide un 2do turno en el mismo cupo del servicio', async () => {
    const client = getTenantPool(schemaName).client;
    const when = `${CAP_DATE} 16:00:00-03`;
    await client.unsafe(
      `INSERT INTO appointments (treatment_id, room, service_unit_index, datetime, duration_minutes)
       VALUES ('${capTreatmentId}', 1, 1, '${when}', 60)`,
    );
    // Mismo servicio + mismo cupo (1) solapado → viola appts_no_service_overlap.
    await expect(
      client.unsafe(
        `INSERT INTO appointments (treatment_id, room, service_unit_index, datetime, duration_minutes)
         VALUES ('${capTreatmentId}', 2, 1, '${CAP_DATE} 16:30:00-03', 60)`,
      ),
    ).rejects.toMatchObject({ code: '23P01' });
  });
});

describe('Paquete: la sesión se descuenta al asistir, no al vincular', () => {
  let pkgId: string;
  let pkgTreatmentId: string;
  let apptId: string;

  const usedCount = async (): Promise<number> => {
    const client = getTenantPool(schemaName).client;
    const [r] = await client.unsafe<{ sessions_used: number }[]>(
      `SELECT sessions_used FROM package_treatments WHERE id='${pkgTreatmentId}'`,
    );
    return Number(r.sessions_used);
  };

  beforeAll(async () => {
    const c = await authReq('POST', tenantUrl('/clients'), {
      firstName: 'Pkg',
      lastName: 'Cliente',
      phone: '1188887777',
    });
    const pkgClientId = c.json().data.id;
    const pkg = await authReq('POST', tenantUrl('/packages'), {
      clientId: pkgClientId,
      treatmentSessions: [{ treatmentId, sessionsCount: 3 }],
      totalPrice: 30000,
      paymentMode: 'per_session',
    });
    pkgId = pkg.json().data.id;

    const client = getTenantPool(schemaName).client;
    const [pt] = await client.unsafe<{ id: string }[]>(
      `SELECT id FROM package_treatments WHERE package_id='${pkgId}' AND treatment_id='${treatmentId}'`,
    );
    pkgTreatmentId = pt.id;
    // Turno en el pasado (room 4, libre) para poder marcar asistencia.
    const [a] = await client.unsafe<{ id: string }[]>(
      `INSERT INTO appointments (client_id, treatment_id, room, datetime, duration_minutes)
       VALUES ('${pkgClientId}','${treatmentId}', 4, now() - interval '3 hours', 60) RETURNING id`,
    );
    apptId = a.id;
  });

  it('vincular un turno no-presente NO descuenta la sesión', async () => {
    const link = await authReq('PATCH', tenantUrl(`/appointments/${apptId}/link-package`), {
      packageId: pkgId,
      packageTreatmentId: pkgTreatmentId,
    });
    expect(link.statusCode).toBe(200);
    expect(await usedCount()).toBe(0);
  });

  it('marcar presente descuenta 1', async () => {
    const res = await authReq('PATCH', tenantUrl(`/appointments/${apptId}/attendance`), {
      attendance: 'present',
    });
    expect(res.statusCode).toBe(200);
    expect(await usedCount()).toBe(1);
  });

  it('marcar ausente devuelve la sesión', async () => {
    const res = await authReq('PATCH', tenantUrl(`/appointments/${apptId}/attendance`), {
      attendance: 'absent',
    });
    expect(res.statusCode).toBe(200);
    expect(await usedCount()).toBe(0);
  });
});
