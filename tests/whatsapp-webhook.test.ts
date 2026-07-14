import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAll, db, getTenantPool, sql } from '../src/db/index.js';
import { tenants } from '../src/db/global/schema.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import { buildApp } from '../src/server.js';

const SLUG = 'testwapp';
const SCHEMA = `tenant_${SLUG}`;
const WAMID_FUTURE = 'wamid.TEST_FUTURE';
const WAMID_FAILED = 'wamid.TEST_FAILED';

let app: FastifyInstance;
let futureApptId: string;
let pastApptId: string;

function buttonPayload(appointmentId: string, reply: 'yes' | 'no'): string {
  return JSON.stringify({ t: SCHEMA, a: appointmentId, r: reply });
}

function postEvent(value: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: '/webhooks/whatsapp',
    payload: {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value }] }],
    },
  });
}

async function messageRow(wamid: string) {
  const { client } = getTenantPool(SCHEMA);
  const rows = await client<
    { status: string; response: string; errorCode: number | null }[]
  >`
    SELECT status, response, error_code AS "errorCode"
    FROM reminder_messages WHERE wa_message_id = ${wamid}
  `;
  return rows[0];
}

async function confirmationOf(appointmentId: string) {
  const { client } = getTenantPool(SCHEMA);
  const rows = await client<{ confirmationStatus: string }[]>`
    SELECT confirmation_status AS "confirmationStatus" FROM appointments
    WHERE id = ${appointmentId}
  `;
  return rows[0]?.confirmationStatus;
}

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await db.delete(tenants).where(eq(tenants.slug, SLUG));
  await sql`DELETE FROM whatsapp_message_index WHERE tenant_schema = ${SCHEMA}`;

  app = await buildApp();
  await app.ready();

  await createTenantSchema({ slug: SLUG, name: 'Test WhatsApp', failIfExists: false });
  const { client } = getTenantPool(SCHEMA);

  // Seed directo por SQL: el webhook es público, no hace falta pasar por la API.
  const [cli] = await client<[{ id: string }]>`
    INSERT INTO clients (first_name, last_name, phone)
    VALUES ('Ana', 'Test', '11 2345-6789') RETURNING id
  `;
  const [treatment] = await client<[{ id: string }]>`
    INSERT INTO treatments (name, price) VALUES ('Facial', 5000) RETURNING id
  `;
  const [future] = await client<[{ id: string }]>`
    INSERT INTO appointments (client_id, treatment_id, room, datetime, duration_minutes)
    VALUES (${cli!.id}, ${treatment!.id}, 1, now() + interval '24 hours', 60) RETURNING id
  `;
  futureApptId = future!.id;
  const [past] = await client<[{ id: string }]>`
    INSERT INTO appointments (client_id, treatment_id, room, datetime, duration_minutes)
    VALUES (${cli!.id}, ${treatment!.id}, 2, now() - interval '2 hours', 60) RETURNING id
  `;
  pastApptId = past!.id;

  // Mensajes "ya enviados" por el motor + su fila de ruteo en el índice global.
  for (const [apptId, offset, wamid] of [
    [futureApptId, 24, WAMID_FUTURE],
    [futureApptId, 4, WAMID_FAILED],
  ] as const) {
    await client`
      INSERT INTO reminder_messages (appointment_id, offset_hours, template_key, phone, status, wa_message_id)
      VALUES (${apptId}, ${offset}, 'casual', '5491123456789', 'sent', ${wamid})
    `;
    await sql`
      INSERT INTO whatsapp_message_index (wa_message_id, tenant_schema)
      VALUES (${wamid}, ${SCHEMA}) ON CONFLICT (wa_message_id) DO NOTHING
    `;
  }
});

afterAll(async () => {
  await app.close();
  await sql.unsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await db.delete(tenants).where(eq(tenants.slug, SLUG));
  await sql`DELETE FROM whatsapp_message_index WHERE tenant_schema = ${SCHEMA}`;
  await closeAll();
});

describe('GET /webhooks/whatsapp (verificación)', () => {
  it('devuelve el challenge cuando el verify token coincide', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=12345',
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('12345');
  });

  it('rechaza un verify token incorrecto', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=malo&hub.challenge=12345',
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('POST /webhooks/whatsapp — estados de entrega', () => {
  it('aplica delivered y read, sin retroceder ante eventos fuera de orden', async () => {
    let res = await postEvent({ statuses: [{ id: WAMID_FUTURE, status: 'delivered' }] });
    expect(res.statusCode).toBe(200);
    expect((await messageRow(WAMID_FUTURE))?.status).toBe('delivered');

    res = await postEvent({ statuses: [{ id: WAMID_FUTURE, status: 'read' }] });
    expect(res.statusCode).toBe(200);
    expect((await messageRow(WAMID_FUTURE))?.status).toBe('read');

    // Un delivered tardío no debe pisar el read.
    res = await postEvent({ statuses: [{ id: WAMID_FUTURE, status: 'delivered' }] });
    expect(res.statusCode).toBe(200);
    expect((await messageRow(WAMID_FUTURE))?.status).toBe('read');
  });

  it('marca failed con su código de error', async () => {
    const res = await postEvent({
      statuses: [{ id: WAMID_FAILED, status: 'failed', errors: [{ code: 131026 }] }],
    });
    expect(res.statusCode).toBe(200);
    const row = await messageRow(WAMID_FAILED);
    expect(row?.status).toBe('failed');
    expect(row?.errorCode).toBe(131026);
  });

  it('ignora estados de mensajes no indexados', async () => {
    const res = await postEvent({ statuses: [{ id: 'wamid.DESCONOCIDO', status: 'read' }] });
    expect(res.statusCode).toBe(200);
  });
});

describe('POST /webhooks/whatsapp — respuestas de botón', () => {
  it('un tap de "sí" confirma el turno y registra la respuesta en el mensaje', async () => {
    const res = await postEvent({
      messages: [
        {
          from: '5491123456789',
          id: 'wamid.REPLY1',
          type: 'button',
          button: { payload: buttonPayload(futureApptId, 'yes'), text: 'Sí, voy' },
          context: { id: WAMID_FUTURE },
        },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(await confirmationOf(futureApptId)).toBe('confirmed');
    expect((await messageRow(WAMID_FUTURE))?.response).toBe('confirmed');
  });

  it('ignora respuestas sobre turnos pasados', async () => {
    const res = await postEvent({
      messages: [
        {
          from: '5491123456789',
          id: 'wamid.REPLY2',
          type: 'button',
          button: { payload: buttonPayload(pastApptId, 'no'), text: 'No puedo' },
        },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(await confirmationOf(pastApptId)).toBe('none');
  });

  it('ignora payloads malformados y texto libre sin romper', async () => {
    const malformed = await postEvent({
      messages: [{ from: '549', id: 'w', type: 'button', button: { payload: 'no-json' } }],
    });
    expect(malformed.statusCode).toBe(200);

    const freeText = await postEvent({
      messages: [{ from: '549', id: 'w2', type: 'text' }],
    });
    expect(freeText.statusCode).toBe(200);
  });

  it('ignora payloads con tenant desconocido', async () => {
    const res = await postEvent({
      messages: [
        {
          from: '549',
          id: 'w3',
          type: 'button',
          button: {
            payload: JSON.stringify({ t: 'tenant_inexistente', a: futureApptId, r: 'no' }),
          },
        },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(await confirmationOf(futureApptId)).toBe('confirmed'); // sin cambios
  });
});
