import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeAll, db, sql } from '../src/db/index.js';
import { tenants, tenantPaymentMethods, users } from '../src/db/global/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import { invalidateTenantCache } from '../src/lib/tenant.js';
import { buildApp } from '../src/server.js';
import { createPendingSubscription, cancelSubscription } from '../src/modules/billing/mp.client.js';

// Estado controlable de los mocks del cliente de suscripciones (preapproval).
const mp = vi.hoisted(() => ({
  subStatus: 'pending' as string, // getSubscription().status
  nextPaymentDate: null as string | null,
  chargedQuantity: 0,
  lastChargedDate: null as string | null,
  recurringResult: 'approved' as string, // getAuthorizedPayment().payment.status
}));

let tenantId = '';
// id de la suscripción que el webhook recibe (lo fijamos en cada test).
let webhookSubId = 'mp-sub-NEW';

vi.mock('../src/modules/billing/mp.client.js', () => ({
  createPendingSubscription: vi.fn(async () => ({
    subscriptionId: 'mp-sub-NEW',
    initPoint: 'https://mp/checkout',
    status: 'pending',
  })),
  getSubscription: vi.fn(async (id: string) => ({
    id,
    status: mp.subStatus,
    init_point: 'https://mp/checkout',
    external_reference: tenantId,
    next_payment_date: mp.nextPaymentDate,
    summarized: { charged_quantity: mp.chargedQuantity, last_charged_date: mp.lastChargedDate },
  })),
  getAuthorizedPayment: vi.fn(async (id: string) => ({
    id,
    preapproval_id: webhookSubId,
    external_reference: tenantId,
    status: 'processed',
    payment: { id: 555, status: mp.recurringResult, status_detail: 'x' },
  })),
  getPayment: vi.fn(async (id: string | number) => ({
    id,
    status: 'approved',
    payment_method_id: 'visa',
    card: { last_four_digits: '1234', expiration_month: 11, expiration_year: 2030 },
  })),
  cancelSubscription: vi.fn(async (id: string) => ({ id, status: 'cancelled' })),
}));

const SLUG = 'billingtest';
const OWNER_EMAIL = 'owner@billingtest.com';
const ADMIN_EMAIL = 'admin@billingtest.com';
const PASSWORD = 'Test1234!';

let app: FastifyInstance;
let ownerToken: string;
let adminToken: string;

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

// POST al webhook de MP (sin firma: MP_WEBHOOK_SECRET vacío en test).
function webhook(topic: string, id: string) {
  return app.inject({
    method: 'POST',
    url: `/webhooks/mercadopago?data.id=${id}`,
    payload: { type: topic, data: { id } },
  });
}

async function setTenant(patch: Record<string, unknown>): Promise<void> {
  await db.update(tenants).set(patch).where(eq(tenants.id, tenantId));
  invalidateTenantCache(tenantId);
}

async function getTenant() {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  return t!;
}

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password: PASSWORD } });
  expect(res.statusCode).toBe(200);
  return res.json().data.accessToken;
}

beforeAll(async () => {
  await db.delete(tenantPaymentMethods);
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
  await db.delete(tenantPaymentMethods);
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(users).where(eq(users.email, ADMIN_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));
  await closeAll();
});

beforeEach(() => {
  mp.subStatus = 'pending';
  mp.nextPaymentDate = null;
  mp.chargedQuantity = 0;
  mp.lastChargedDate = null;
  mp.recurringResult = 'approved';
  webhookSubId = 'mp-sub-NEW';
  vi.mocked(createPendingSubscription).mockClear();
  vi.mocked(cancelSubscription).mockClear();
});

describe('Billing status', () => {
  it('returns trial status with daysLeft and graceDays', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, active: true });
    const res = await reqAs(ownerToken, 'GET', billingUrl('/status'));
    expect(res.statusCode).toBe(200);
    const d = res.json().data;
    expect(d.plan).toBe('trial');
    expect(d.daysLeft).toBeGreaterThan(0);
    expect(d.graceDays).toBeGreaterThan(0);
  });
});

describe('Billing subscribe (checkout hosteado)', () => {
  it('creates a pending preapproval and returns initPoint', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, active: true, mpSubscriptionId: null, mpPendingSubscriptionId: null });

    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), { payerEmail: 'pagador@gmail.com' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('pending');
    expect(res.json().data.initPoint).toBe('https://mp/checkout');

    const t = await getTenant();
    // La pending vive "en vuelo" sin ensuciar el estado real: el tenant sigue en
    // trial (con su acceso) hasta que el webhook `authorized` la promocione.
    expect(t.mpPendingSubscriptionId).toBe('mp-sub-NEW');
    expect(t.mpSubscriptionId).toBeNull();
    expect(t.subscriptionStatus).toBeNull();
    expect(t.mpPendingPayerEmail).toBe('pagador@gmail.com');
    expect(t.plan).toBe('trial');
  });

  it('defaults payerEmail to the account email when not provided', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, active: true, mpSubscriptionId: null, mpPendingSubscriptionId: null });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), {});
    expect(res.statusCode).toBe(200);
    const t = await getTenant();
    expect(t.mpPendingPayerEmail).toBe(OWNER_EMAIL);
  });

  it('reuses the in-flight pending init_point instead of creating a new one (same email)', async () => {
    await setTenant({
      plan: 'trial', subscriptionStatus: null, active: true,
      mpSubscriptionId: null, mpPendingSubscriptionId: 'mp-sub-NEW',
      mpPendingPayerEmail: 'pagador@gmail.com',
    });
    mp.subStatus = 'pending';

    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), { payerEmail: 'pagador@gmail.com' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.initPoint).toBe('https://mp/checkout');
    // No se creó una preapproval nueva: se reutilizó la en vuelo.
    expect(vi.mocked(createPendingSubscription)).not.toHaveBeenCalled();
  });

  it('activates immediately if the in-flight pending is already authorized', async () => {
    await setTenant({
      plan: 'trial', subscriptionStatus: null, active: true,
      mpSubscriptionId: null, mpPendingSubscriptionId: 'mp-sub-NEW',
      mpPendingPayerEmail: 'pagador@gmail.com',
    });
    mp.subStatus = 'authorized';

    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), { payerEmail: 'pagador@gmail.com' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('active');

    const t = await getTenant();
    expect(t.plan).toBe('active');
    expect(t.subscriptionStatus).toBe('active');
    expect(t.active).toBe(true);
    expect(t.mpSubscriptionId).toBe('mp-sub-NEW');
    expect(t.mpPendingSubscriptionId).toBeNull();
  });

  it('rejects subscribing when already active', async () => {
    await setTenant({ plan: 'active', subscriptionStatus: 'active', active: true, mpSubscriptionId: 'mp-sub-X' });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/subscribe'), {});
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('ALREADY_SUBSCRIBED');
  });
});

describe('Webhook (subscription_preapproval) — authorization', () => {
  it('promotes the in-flight pending to active when MP authorizes it', async () => {
    webhookSubId = 'mp-sub-AUTH';
    await setTenant({
      plan: 'trial', subscriptionStatus: null, active: true,
      mpSubscriptionId: null, mpPendingSubscriptionId: 'mp-sub-AUTH',
    });
    mp.subStatus = 'authorized';

    const res = await webhook('subscription_preapproval', 'mp-sub-AUTH');
    expect(res.statusCode).toBe(200);

    const t = await getTenant();
    expect(t.plan).toBe('active');
    expect(t.subscriptionStatus).toBe('active');
    expect(t.active).toBe(true);
    expect(t.mpSubscriptionId).toBe('mp-sub-AUTH');
    expect(t.mpPendingSubscriptionId).toBeNull();
  });

  it('does NOT flip the tenant to pending on a pending preapproval event (abandoned checkout)', async () => {
    // El pagador creó la preapproval pero no completó el checkout: MP la reporta
    // `pending`. El tenant debe conservar su estado real (trial), no quedar en un
    // "pending" fantasma.
    webhookSubId = 'mp-sub-AUTH';
    await setTenant({
      plan: 'trial', subscriptionStatus: null, active: true,
      mpSubscriptionId: null, mpPendingSubscriptionId: 'mp-sub-AUTH',
    });
    mp.subStatus = 'pending';

    const res = await webhook('subscription_preapproval', 'mp-sub-AUTH');
    expect(res.statusCode).toBe(200);

    const t = await getTenant();
    expect(t.plan).toBe('trial');
    expect(t.subscriptionStatus).toBeNull();
    expect(t.mpPendingSubscriptionId).toBe('mp-sub-AUTH'); // sigue en vuelo
  });

  it('ignores a cancelled event for a superseded preapproval (card replacement) — keeps the tenant active', async () => {
    // Tras cambiar la tarjeta, la preapproval nueva ya es la vigente y cancelamos
    // la vieja en MP; MP dispara un `cancelled` para ESE id viejo. Ese evento
    // resuelve el tenant por external_reference pero no debe cancelarlo.
    webhookSubId = 'mp-sub-OLD';
    await setTenant({
      plan: 'active', subscriptionStatus: 'active', active: true,
      mpSubscriptionId: 'mp-sub-NEW', mpPendingSubscriptionId: null,
    });
    mp.subStatus = 'cancelled';

    const res = await webhook('subscription_preapproval', 'mp-sub-OLD');
    expect(res.statusCode).toBe(200);

    const t = await getTenant();
    expect(t.subscriptionStatus).toBe('active'); // sin el guard quedaría 'canceled'
    expect(t.plan).toBe('active');
    expect(t.active).toBe(true);
    expect(t.mpSubscriptionId).toBe('mp-sub-NEW');
  });

  it('releases the in-flight pending and keeps the real state when MP rejects/cancels it', async () => {
    // Primer pago rechazado / checkout cancelado: MP deja la preapproval en vuelo
    // en `cancelled`. Nunca fue la suscripción vigente, así que el tenant conserva
    // su estado real (trial) y solo se libera la pending para poder reintentar.
    webhookSubId = 'mp-pend-REJ';
    await setTenant({
      plan: 'trial', subscriptionStatus: null, active: true,
      mpSubscriptionId: null, mpPendingSubscriptionId: 'mp-pend-REJ',
    });
    mp.subStatus = 'cancelled';

    const res = await webhook('subscription_preapproval', 'mp-pend-REJ');
    expect(res.statusCode).toBe(200);

    const t = await getTenant();
    expect(t.plan).toBe('trial'); // sin el guard quedaría 'canceled'
    expect(t.subscriptionStatus).toBeNull();
    expect(t.active).toBe(true);
    expect(t.mpPendingSubscriptionId).toBeNull(); // pending liberada
  });
});

describe('Webhook (subscription_authorized_payment) — recurring charge', () => {
  it('goes past_due (keeping access during grace) when a recurring charge is rejected', async () => {
    webhookSubId = 'mp-sub-REC';
    await setTenant({
      plan: 'active', subscriptionStatus: 'active', active: true,
      mpSubscriptionId: 'mp-sub-REC', pastDueAt: null,
    });
    // El tenant ya pagó antes (tarjeta persistida) → aplica la gracia (uso justo:
    // sin historial de pago, el rechazo suspende de inmediato).
    await db
      .insert(tenantPaymentMethods)
      .values({ tenantId, brand: 'visa', lastFour: '1234', expMonth: 11, expYear: 2030, updatedAt: new Date() })
      .onConflictDoNothing({ target: tenantPaymentMethods.tenantId });
    mp.recurringResult = 'rejected';

    const res = await webhook('subscription_authorized_payment', 'ap-1');
    expect(res.statusCode).toBe(200);

    const t = await getTenant();
    expect(t.subscriptionStatus).toBe('past_due');
    expect(t.active).toBe(true); // gracia: el acceso no se corta todavía
    expect(t.pastDueAt).not.toBeNull();
  });

  it('ignores a rejected first charge for an in-flight pending (does not demote the real state)', async () => {
    // El primer cobro de un alta se rechaza mientras la preapproval sigue en vuelo
    // (nunca fue la vigente). No debe mandar al tenant a past_due: conserva trial.
    webhookSubId = 'mp-pend-REJ2';
    await setTenant({
      plan: 'trial', subscriptionStatus: null, active: true,
      mpSubscriptionId: null, mpPendingSubscriptionId: 'mp-pend-REJ2', pastDueAt: null,
    });
    mp.recurringResult = 'rejected';

    const res = await webhook('subscription_authorized_payment', 'ap-rej');
    expect(res.statusCode).toBe(200);

    const t = await getTenant();
    expect(t.plan).toBe('trial'); // sin el guard quedaría 'past_due'/suspendido
    expect(t.subscriptionStatus).toBeNull();
    expect(t.active).toBe(true);
    expect(t.pastDueAt).toBeNull();
  });
});

describe('Billing cancel', () => {
  it('forbids cancel for non-owner roles', async () => {
    await setTenant({ plan: 'active', subscriptionStatus: 'active', active: true, mpSubscriptionId: 'mp-sub-X' });
    const res = await reqAs(adminToken, 'POST', billingUrl('/cancel'));
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('INSUFFICIENT_ROLE');
  });

  it('cancels at period end keeping access until next_payment_date', async () => {
    const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    await setTenant({ plan: 'active', subscriptionStatus: 'active', active: true, mpSubscriptionId: 'mp-sub-X' });
    mp.subStatus = 'authorized';
    mp.nextPaymentDate = periodEnd.toISOString();

    const res = await reqAs(ownerToken, 'POST', billingUrl('/cancel'));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.accessUntil).toBe(periodEnd.toISOString());
    expect(vi.mocked(cancelSubscription)).toHaveBeenCalledWith('mp-sub-X');

    const t = await getTenant();
    expect(t.subscriptionStatus).toBe('canceled');
    expect(t.active).toBe(true); // conserva acceso
    expect(t.subscriptionEndsAt!.toISOString()).toBe(periodEnd.toISOString());
  });
});
