import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeAll, db, sql } from '../src/db/index.js';
import { tenants, tenantPaymentMethods, users } from '../src/db/global/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import { invalidateTenantCache } from '../src/lib/tenant.js';
import { buildApp } from '../src/server.js';
import { AppError } from '../src/lib/errors.js';
import {
  cancelSubscription,
  createSubscription,
  getSubscription,
  updateSubscriptionCard,
} from '../src/modules/billing/mp.client.js';

// Estado controlable que devuelven los mocks del cliente de MP.
const mp = vi.hoisted(() => ({
  createStatus: 'authorized' as string, // estado que MP devuelve al crear la preapproval
  updateStatus: 'authorized' as string, // estado tras actualizar la tarjeta (PUT)
  subStatus: 'authorized' as string, // estado consultado por el webhook
  paymentStatus: 'approved' as string,
}));

vi.mock('../src/modules/billing/mp.client.js', () => ({
  // Alta nueva: crea una preapproval autorizada a partir del card token.
  createSubscription: vi.fn(async () => ({
    subscriptionId: 'mp-sub-123',
    status: mp.createStatus,
  })),
  // Reactivación: actualiza la tarjeta de la preapproval existente (PUT).
  updateSubscriptionCard: vi.fn(async (id: string) => ({ id, status: mp.updateStatus })),
  cancelSubscription: vi.fn(async (id: string) => ({ id, status: 'cancelled' })),
  getSubscription: vi.fn(async (id: string) => ({ id, status: mp.subStatus })),
  // El authorized_payment enlaza con la suscripción vía preapproval_id e incluye
  // el id del pago, que el webhook usa para recuperar la tarjeta vía getPayment.
  getAuthorizedPayment: vi.fn(async (id: string) => ({
    id,
    preapproval_id: 'mp-sub-123',
    payment: { id: 987654, status: mp.paymentStatus },
  })),
  // La tarjeta se recupera del pago recurrente confirmado (nunca la vemos cruda).
  getPayment: vi.fn(async (id: number) => ({
    id,
    status: 'approved',
    payment_method_id: 'visa',
    card: { last_four_digits: '1234', expiration_month: 11, expiration_year: 2030 },
  })),
}));

// Body válido para POST /subscribe: el frontend envía solo el card token.
const CARD_BODY = { cardToken: 'tok-test' };

const SLUG = 'billingtest';
const OWNER_EMAIL = 'owner@billingtest.com';
const ADMIN_EMAIL = 'admin@billingtest.com';
const PASSWORD = 'Test1234!';
const MP_SUB_ID = 'mp-sub-123';

let app: FastifyInstance;
let ownerToken: string;
let adminToken: string;
let tenantId: string;

function billingUrl(path: string): string {
  return `/api/v1/${tenantId}/billing${path}`;
}

function reqAs(token: string, method: 'GET' | 'POST', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

async function setTenant(patch: Record<string, unknown>): Promise<void> {
  await db.update(tenants).set(patch).where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

async function login(email: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  return res.json().data.accessToken;
}

beforeAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(users).where(eq(users.email, ADMIN_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));

  app = await buildApp();
  await app.ready();

  const tenant = await createTenantSchema({ slug: SLUG, name: 'Billing Test', failIfExists: false });
  tenantId = tenant.id;

  const passwordHash = await hashPassword(PASSWORD);
  await db.insert(users).values([
    { tenantId, email: OWNER_EMAIL, passwordHash, role: 'owner', firstName: 'Own', lastName: 'Er', active: true, emailVerified: true },
    { tenantId, email: ADMIN_EMAIL, passwordHash, role: 'admin', firstName: 'Ad', lastName: 'Min', active: true, emailVerified: true },
  ]);

  ownerToken = await login(OWNER_EMAIL);
  adminToken = await login(ADMIN_EMAIL);
});

afterAll(async () => {
  await app.close();
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(users).where(eq(users.email, ADMIN_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));
  await closeAll();
});

describe('Billing status', () => {
  it('returns trial status with daysLeft for a fresh tenant', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, mpSubscriptionId: null, active: true });
    const res = await reqAs(ownerToken, 'GET', billingUrl('/status'));
    expect(res.statusCode).toBe(200);
    const d = res.json().data;
    expect(d.plan).toBe('trial');
    expect(d.subscriptionStatus).toBeNull();
    expect(d.daysLeft).toBeGreaterThan(0);
  });
});

describe('Billing subscribe', () => {
  it('creates a subscription and activates the tenant when MP authorizes the card', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, mpSubscriptionId: null, active: true });
    mp.createStatus = 'authorized';
    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), CARD_BODY);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('active');

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.mpSubscriptionId).toBe(MP_SUB_ID);
    expect(t!.subscriptionStatus).toBe('active');
    expect(t!.plan).toBe('active');
    expect(t!.active).toBe(true);
  });

  it('leaves the subscription pending when MP still processes the verification', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, mpSubscriptionId: null, active: true });
    mp.createStatus = 'pending';
    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), CARD_BODY);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('pending');

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.mpSubscriptionId).toBe(MP_SUB_ID);
    expect(t!.subscriptionStatus).toBe('pending');
    // El plan no cambia hasta que el webhook confirme la autorización.
    expect(t!.plan).toBe('trial');
    mp.createStatus = 'authorized';
  });

  it('returns 400 when the card token is missing', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, mpSubscriptionId: null, active: true });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'));
    expect(res.statusCode).toBe(400);
  });

  it('returns 402 CARD_REJECTED when MercadoPago rejects the card', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, mpSubscriptionId: null, active: true });
    // mp.client traduce el 4xx de MP (tarjeta rechazada/token inválido) a 402.
    vi.mocked(createSubscription).mockRejectedValueOnce(
      new AppError(402, 'CARD_REJECTED', 'La tarjeta fue rechazada. Verificá los datos o probá con otra tarjeta.'),
    );
    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), CARD_BODY);
    expect(res.statusCode).toBe(402);
    expect(res.json().code).toBe('CARD_REJECTED');
  });

  it('propagates 502 MP_API_ERROR when MercadoPago is unavailable', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, mpSubscriptionId: null, active: true });
    vi.mocked(createSubscription).mockRejectedValueOnce(
      new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago'),
    );
    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), CARD_BODY);
    expect(res.statusCode).toBe(502);
    expect(res.json().code).toBe('MP_API_ERROR');
  });

  it('allows subscribing from an expired (inactive) tenant via billingGuard', async () => {
    await setTenant({ plan: 'expired', subscriptionStatus: null, mpSubscriptionId: null, active: false });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), CARD_BODY);
    expect(res.statusCode).toBe(200);
  });

  it('rejects subscribing when the tenant already has an active plan', async () => {
    await setTenant({ plan: 'active', subscriptionStatus: 'active', active: true });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), CARD_BODY);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('ALREADY_SUBSCRIBED');
  });
});

describe('Billing reactivation (card token / PUT)', () => {
  it('reactivates a past_due tenant by updating the card, without a new preapproval', async () => {
    vi.mocked(cancelSubscription).mockClear();
    vi.mocked(updateSubscriptionCard).mockClear();
    mp.updateStatus = 'authorized';
    await setTenant({
      plan: 'past_due',
      subscriptionStatus: 'past_due',
      mpSubscriptionId: 'mp-sub-OLD',
      active: true,
    });

    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), CARD_BODY);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('active');

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    // Sigue apuntando a la MISMA suscripción: se actualizó la tarjeta, no se creó otra.
    expect(t!.mpSubscriptionId).toBe('mp-sub-OLD');
    expect(t!.subscriptionStatus).toBe('active');
    expect(t!.plan).toBe('active');
    expect(t!.active).toBe(true);
    // No se cancela ni se crea una preapproval nueva.
    expect(vi.mocked(updateSubscriptionCard)).toHaveBeenCalledWith('mp-sub-OLD', 'tok-test');
    expect(vi.mocked(cancelSubscription)).not.toHaveBeenCalled();
  });

  it('reactivates a paused tenant the same way', async () => {
    vi.mocked(cancelSubscription).mockClear();
    mp.updateStatus = 'authorized';
    await setTenant({
      plan: 'paused',
      subscriptionStatus: 'paused',
      mpSubscriptionId: 'mp-sub-OLD2',
      active: false,
    });

    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), CARD_BODY);
    expect(res.statusCode).toBe(200);

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.mpSubscriptionId).toBe('mp-sub-OLD2');
    expect(t!.subscriptionStatus).toBe('active');
    expect(t!.active).toBe(true);
    expect(vi.mocked(cancelSubscription)).not.toHaveBeenCalled();
  });
});

describe('Billing payment method update', () => {
  it('updates the card of an active subscription', async () => {
    vi.mocked(updateSubscriptionCard).mockClear();
    mp.updateStatus = 'authorized';
    await setTenant({ plan: 'active', subscriptionStatus: 'active', mpSubscriptionId: MP_SUB_ID, active: true });

    const res = await reqAs(ownerToken, 'POST', billingUrl('/payment-method'), CARD_BODY);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.ok).toBe(true);
    expect(vi.mocked(updateSubscriptionCard)).toHaveBeenCalledWith(MP_SUB_ID, 'tok-test');
  });

  it('rejects the update when there is no active subscription', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, mpSubscriptionId: null, active: true });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/payment-method'), CARD_BODY);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('NO_SUBSCRIPTION');
  });
});

describe('Billing cancel', () => {
  it('forbids cancel for non-owner roles', async () => {
    await setTenant({ plan: 'active', subscriptionStatus: 'active', mpSubscriptionId: MP_SUB_ID, active: true });
    const res = await reqAs(adminToken, 'POST', billingUrl('/cancel'));
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('INSUFFICIENT_ROLE');
  });

  it('cancels for owner and deactivates the tenant', async () => {
    await setTenant({ plan: 'active', subscriptionStatus: 'active', mpSubscriptionId: MP_SUB_ID, active: true });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/cancel'));
    expect(res.statusCode).toBe(200);

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.plan).toBe('canceled');
    expect(t!.subscriptionStatus).toBe('canceled');
    expect(t!.active).toBe(false);
  });

  it('keeps access until period end using next_payment_date', async () => {
    await setTenant({ plan: 'active', subscriptionStatus: 'active', mpSubscriptionId: MP_SUB_ID, active: true });
    const nextPayment = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    vi.mocked(getSubscription).mockResolvedValueOnce({
      id: MP_SUB_ID,
      status: 'authorized',
      next_payment_date: nextPayment.toISOString(),
    });

    const res = await reqAs(ownerToken, 'POST', billingUrl('/cancel'));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.accessUntil).toBe(nextPayment.toISOString());

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    // Conserva el acceso: plan/active quedan vigentes hasta subscriptionEndsAt.
    expect(t!.plan).toBe('active');
    expect(t!.active).toBe(true);
    expect(t!.subscriptionStatus).toBe('canceled');
    expect(t!.subscriptionEndsAt?.toISOString()).toBe(nextPayment.toISOString());
  });

  it('honors the paid period via summarized when next_payment_date is stale', async () => {
    // Ventana post-débito: MP ya cobró la cuota pero next_payment_date sigue
    // apuntando al pasado. El período pagado se deriva de last_charged_date + 1 mes.
    await setTenant({ plan: 'active', subscriptionStatus: 'active', mpSubscriptionId: MP_SUB_ID, active: true });
    const lastCharged = new Date(Date.now() - 24 * 60 * 60 * 1000); // ayer
    vi.mocked(getSubscription).mockResolvedValueOnce({
      id: MP_SUB_ID,
      status: 'authorized',
      next_payment_date: lastCharged.toISOString(), // pasado (aún no corrida)
      summarized: { charged_quantity: 1, last_charged_date: lastCharged.toISOString() },
    });

    const res = await reqAs(ownerToken, 'POST', billingUrl('/cancel'));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.accessUntil).not.toBeNull();

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.plan).toBe('active');
    expect(t!.active).toBe(true);
    expect(t!.subscriptionStatus).toBe('canceled');
    // Fin del período = último cobro + 1 mes (futuro).
    expect(t!.subscriptionEndsAt!.getTime()).toBeGreaterThan(Date.now());
  });
});

describe('MercadoPago webhook', () => {
  // En entorno de test (NODE_ENV != production) sin MP_WEBHOOK_SECRET, la
  // verificación de firma se omite, lo que permite ejercitar la lógica de mapeo.
  function webhook(body: unknown, dataId = MP_SUB_ID) {
    return app.inject({
      method: 'POST',
      url: `/webhooks/mercadopago?data.id=${dataId}`,
      payload: body as object,
    });
  }

  it('activates the tenant when MP reports authorized', async () => {
    await setTenant({ plan: 'pending', subscriptionStatus: 'pending', mpSubscriptionId: MP_SUB_ID, active: false });
    mp.subStatus = 'authorized';

    const res = await webhook({ type: 'subscription_preapproval', data: { id: MP_SUB_ID } });
    expect(res.statusCode).toBe(200);

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.plan).toBe('active');
    expect(t!.subscriptionStatus).toBe('active');
    expect(t!.active).toBe(true);
  });

  it('is idempotent on repeated authorized events', async () => {
    const res = await webhook({ type: 'subscription_preapproval', data: { id: MP_SUB_ID } });
    expect(res.statusCode).toBe(200);
    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.plan).toBe('active');
    expect(t!.active).toBe(true);
  });

  it('deactivates the tenant when MP reports cancelled', async () => {
    mp.subStatus = 'cancelled';
    const res = await webhook({ type: 'subscription_preapproval', data: { id: MP_SUB_ID } });
    expect(res.statusCode).toBe(200);
    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.plan).toBe('canceled');
    expect(t!.active).toBe(false);
  });

  it('ignores non-subscription event types without changing state', async () => {
    await setTenant({ plan: 'active', subscriptionStatus: 'active', mpSubscriptionId: MP_SUB_ID, active: true });
    mp.subStatus = 'cancelled'; // no debería consultarse
    const res = await webhook({ type: 'payment', data: { id: MP_SUB_ID } });
    expect(res.statusCode).toBe(200);
    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.plan).toBe('active');
    expect(t!.active).toBe(true);
  });

  it('returns 200 for an unknown subscription id', async () => {
    mp.subStatus = 'authorized';
    const res = await webhook({ type: 'subscription_preapproval', data: { id: 'unknown-sub' } }, 'unknown-sub');
    expect(res.statusCode).toBe(200);
  });

  it('returns 500 on a transient processing failure so MP retries', async () => {
    await setTenant({ plan: 'active', subscriptionStatus: 'active', mpSubscriptionId: MP_SUB_ID, active: true });
    vi.mocked(getSubscription).mockRejectedValueOnce(new Error('MP API down'));

    const res = await webhook({ type: 'subscription_preapproval', data: { id: MP_SUB_ID } });
    expect(res.statusCode).toBe(500);

    // El estado del tenant no cambió: el evento se procesará en el reintento.
    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.plan).toBe('active');
    expect(t!.active).toBe(true);
  });

  it('activates the tenant on an approved recurring payment', async () => {
    await setTenant({
      plan: 'past_due',
      subscriptionStatus: 'past_due',
      mpSubscriptionId: MP_SUB_ID,
      active: false,
    });
    mp.paymentStatus = 'approved';

    const res = await webhook({ type: 'subscription_authorized_payment', data: { id: 'ap-ok' } }, 'ap-ok');
    expect(res.statusCode).toBe(200);

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.subscriptionStatus).toBe('active');
    expect(t!.active).toBe(true);

    // La tarjeta del pago aprobado se persiste (recuperada vía getPayment).
    const status = await reqAs(ownerToken, 'GET', billingUrl('/status'));
    const pm = status.json().data.paymentMethod;
    expect(pm).not.toBeNull();
    expect(pm.brand).toBe('visa');
    expect(pm.lastFour).toBe('1234');
  });

  it('marks the tenant past_due on a rejected recurring payment but keeps access during grace', async () => {
    await setTenant({
      plan: 'active',
      subscriptionStatus: 'active',
      mpSubscriptionId: MP_SUB_ID,
      active: true,
      pastDueAt: null,
    });
    mp.paymentStatus = 'rejected';

    const res = await webhook({ type: 'subscription_authorized_payment', data: { id: 'ap-fail' } }, 'ap-fail');
    expect(res.statusCode).toBe(200);

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.subscriptionStatus).toBe('past_due');
    // Un rechazo inicia el período de gracia: el acceso NO se corta todavía
    // (active sigue true) y se marca pastDueAt. El job diario corta luego.
    expect(t!.active).toBe(true);
    expect(t!.pastDueAt).not.toBeNull();
  });

  it('suspends immediately when the FIRST charge is rejected (no payment history)', async () => {
    // Uso justo: sin ningún cobro aprobado previo (sin tarjeta persistida), el
    // rechazo del primer débito no otorga gracia — corta el acceso de inmediato.
    await db.delete(tenantPaymentMethods).where(eq(tenantPaymentMethods.tenantId, tenantId));
    await setTenant({
      plan: 'active',
      subscriptionStatus: 'active',
      mpSubscriptionId: MP_SUB_ID,
      active: true,
      pastDueAt: null,
    });
    mp.paymentStatus = 'rejected';

    const res = await webhook({ type: 'subscription_authorized_payment', data: { id: 'ap-first-fail' } }, 'ap-first-fail');
    expect(res.statusCode).toBe(200);

    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    expect(t!.subscriptionStatus).toBe('past_due');
    expect(t!.active).toBe(false);
    expect(t!.pastDueAt).toBeNull();
  });
});
