import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeAll, db, sql } from '../src/db/index.js';
import { tenants, tenantPaymentMethods, billingCharges, users } from '../src/db/global/schema.js';
import { hashPassword } from '../src/lib/auth.js';
import { createTenantSchema } from '../src/lib/tenant-provisioning.js';
import { invalidateTenantCache } from '../src/lib/tenant.js';
import { buildApp } from '../src/server.js';
import { chargeDueTenant, confirmPayment } from '../src/modules/billing/payments-service.js';

// Estado controlable de los mocks del cliente de Payments API.
const mp = vi.hoisted(() => ({
  paymentStatus: 'approved' as string,
  statusDetail: 'accredited' as string,
  threeDsUrl: null as string | null,
}));

let tenantId = '';

vi.mock('../src/modules/billing/mp-payments.client.js', () => ({
  getOrCreateCustomer: vi.fn(async (email: string) => ({ id: 'cus_test', email })),
  saveCard: vi.fn(async () => ({
    id: 'card_test',
    last_four_digits: '1234',
    expiration_month: 11,
    expiration_year: 2030,
    payment_method: { id: 'visa' },
  })),
  deleteCard: vi.fn(async () => undefined),
  createCardTokenFromSaved: vi.fn(async () => 'tok_from_saved'),
  createPayment: vi.fn(async () => ({
    id: 987654,
    status: mp.paymentStatus,
    status_detail: mp.statusDetail,
    ...(mp.threeDsUrl ? { three_ds_info: { external_resource_url: mp.threeDsUrl } } : {}),
  })),
  getPaymentById: vi.fn(async (id: string | number) => ({
    id,
    status: mp.paymentStatus,
    status_detail: mp.statusDetail,
    metadata: { tenant_id: tenantId, kind: 'recurring' },
  })),
  cardInfoOf: (card: { payment_method?: { id?: string }; last_four_digits?: string; expiration_month?: number; expiration_year?: number }) => ({
    brand: card.payment_method?.id ?? null,
    lastFour: card.last_four_digits ?? null,
    expMonth: card.expiration_month ?? null,
    expYear: card.expiration_year ?? null,
  }),
}));

const SLUG = 'billingtest';
const OWNER_EMAIL = 'owner@billingtest.com';
const ADMIN_EMAIL = 'admin@billingtest.com';
const PASSWORD = 'Test1234!';
const SAVE_BODY = { cardToken: 'tok-front' };
const CHARGE_BODY = { chargeToken: 'tok-charge', deviceId: 'dev-123', dni: '30123456' };

let app: FastifyInstance;
let ownerToken: string;
let adminToken: string;
const log = { info() {}, warn() {}, error() {}, child() { return log; } } as unknown as FastifyBaseLogger;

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
  await db.delete(billingCharges);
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
  await db.delete(billingCharges);
  await sql.unsafe(`DROP SCHEMA IF EXISTS "tenant_${SLUG}" CASCADE`);
  await db.delete(users).where(eq(users.email, OWNER_EMAIL));
  await db.delete(users).where(eq(users.email, ADMIN_EMAIL));
  await db.delete(tenants).where(eq(tenants.slug, SLUG));
  await closeAll();
});

beforeEach(() => {
  mp.paymentStatus = 'approved';
  mp.statusDetail = 'accredited';
  mp.threeDsUrl = null;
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

describe('Billing alta (two tokens: /card save + /charge CIT)', () => {
  it('saves the card, charges, and activates on approval', async () => {
    await setTenant({
      plan: 'trial', subscriptionStatus: null, active: true,
      mpCustomerId: null, mpCardId: null, nextChargeAt: null,
    });
    mp.paymentStatus = 'approved';

    // Paso 1: guardar la tarjeta.
    const save = await reqAs(ownerToken, 'POST', billingUrl('/card'), SAVE_BODY);
    expect(save.statusCode).toBe(200);
    expect(save.json().data.cardId).toBe('card_test');
    expect(save.json().data.chargeRequired).toBe(true);

    // Paso 2: cobrar con la tarjeta guardada + CVV.
    const res = await reqAs(ownerToken, 'POST', billingUrl('/charge'), CHARGE_BODY);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('active');

    const t = await getTenant();
    expect(t.plan).toBe('active');
    expect(t.subscriptionStatus).toBe('active');
    expect(t.active).toBe(true);
    expect(t.mpCustomerId).toBe('cus_test');
    expect(t.mpCardId).toBe('card_test');
    expect(t.nextChargeAt).not.toBeNull();

    // Tarjeta persistida + cobro registrado.
    const status = await reqAs(ownerToken, 'GET', billingUrl('/status'));
    expect(status.json().data.paymentMethod.lastFour).toBe('1234');
  });

  it('returns status rejected and no access when the charge is rejected', async () => {
    await setTenant({ plan: 'expired', subscriptionStatus: null, active: false, mpCustomerId: null, mpCardId: null });

    const save = await reqAs(ownerToken, 'POST', billingUrl('/card'), SAVE_BODY);
    expect(save.statusCode).toBe(200);

    mp.paymentStatus = 'rejected';
    mp.statusDetail = 'cc_rejected_other_reason';
    const res = await reqAs(ownerToken, 'POST', billingUrl('/charge'), CHARGE_BODY);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('rejected');

    const t = await getTenant();
    expect(t.plan).toBe('expired'); // sin acceso
    expect(t.active).toBe(false);
    // La tarjeta quedó guardada para reintentar sin recargarla.
    expect(t.mpCardId).toBe('card_test');
  });

  it('returns pending + threeDsUrl when the charge stays in process', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, active: true, mpCustomerId: null, mpCardId: null });

    await reqAs(ownerToken, 'POST', billingUrl('/card'), SAVE_BODY);

    mp.paymentStatus = 'in_process';
    mp.statusDetail = 'pending_challenge';
    mp.threeDsUrl = 'https://mp/3ds/challenge';
    const res = await reqAs(ownerToken, 'POST', billingUrl('/charge'), CHARGE_BODY);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('pending');
    expect(res.json().data.threeDsUrl).toBe('https://mp/3ds/challenge');

    const t = await getTenant();
    expect(t.plan).toBe('trial'); // aún sin acceso hasta que el webhook confirme
  });

  it('rejects charging when already active', async () => {
    await setTenant({ plan: 'active', subscriptionStatus: 'active', active: true, mpCustomerId: 'cus_test', mpCardId: 'card_test' });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/charge'), CHARGE_BODY);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('ALREADY_SUBSCRIBED');
  });

  it('returns 400 when charging without a card on file', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, active: true, mpCustomerId: null, mpCardId: null });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/charge'), CHARGE_BODY);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('NO_CARD_ON_FILE');
  });

  it('returns 400 when the card token is missing', async () => {
    await setTenant({ plan: 'trial', subscriptionStatus: null, active: true });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/card'), {});
    expect(res.statusCode).toBe(400);
  });
});

describe('Recurring charge (cron, MIT) — state machine', () => {
  async function activeTenantDue(nextChargeAt: Date) {
    await setTenant({
      plan: 'active', subscriptionStatus: 'active', active: true,
      mpCustomerId: 'cus_test', mpCardId: 'card_test',
      nextChargeAt, pastDueAt: null, billingRetryCount: 0,
    });
    return getTenant();
  }

  it('extends the period and clears dunning on an approved charge', async () => {
    const due = new Date(Date.now() - 1000);
    const tenant = await activeTenantDue(due);
    mp.paymentStatus = 'approved';

    await chargeDueTenant(tenant, log);

    const t = await getTenant();
    expect(t.subscriptionStatus).toBe('active');
    expect(t.active).toBe(true);
    expect(t.pastDueAt).toBeNull();
    expect(t.billingRetryCount).toBe(0);
    expect(t.nextChargeAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it('goes past_due with grace and schedules a retry on insufficient funds', async () => {
    const due = new Date(Date.now() - 1000);
    const tenant = await activeTenantDue(due);
    mp.paymentStatus = 'rejected';
    mp.statusDetail = 'cc_rejected_insufficient_amount';

    await chargeDueTenant(tenant, log);

    const t = await getTenant();
    expect(t.subscriptionStatus).toBe('past_due');
    expect(t.active).toBe(true); // gracia: el acceso no se corta todavía
    expect(t.pastDueAt).not.toBeNull();
    expect(t.billingRetryCount).toBe(1);
    // Reintento programado a futuro (no null → sí reintenta).
    expect(t.nextChargeAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it('goes past_due WITHOUT scheduling a blind retry when the card is disabled', async () => {
    const due = new Date(Date.now() - 1000);
    const tenant = await activeTenantDue(due);
    mp.paymentStatus = 'rejected';
    mp.statusDetail = 'cc_rejected_card_disabled';

    await chargeDueTenant(tenant, log);

    const t = await getTenant();
    expect(t.subscriptionStatus).toBe('past_due');
    expect(t.active).toBe(true);
    // Problema de tarjeta → no reintentar a ciegas: espera cambio de tarjeta.
    expect(t.nextChargeAt).toBeNull();
  });

  it('is idempotent: a second charge for the same due date does not double-apply', async () => {
    const due = new Date('2030-01-15T00:00:00.000Z'); // fecha fija → misma idempotency key
    const tenant = await activeTenantDue(due);
    mp.paymentStatus = 'approved';
    await chargeDueTenant(tenant, log);
    const afterFirst = await getTenant();

    // Segundo intento con el MISMO nextChargeAt (forzado) → recordCharge choca con
    // el unique de idempotency_key → sin doble efecto.
    await setTenant({ nextChargeAt: due, subscriptionStatus: 'active' });
    const reRead = await getTenant();
    mp.paymentStatus = 'rejected';
    mp.statusDetail = 'cc_rejected_insufficient_amount';
    await chargeDueTenant(reRead, log);

    const t = await getTenant();
    // El estado no cambió a past_due: el cobro estaba deduplicado.
    expect(t.subscriptionStatus).toBe('active');
    expect(afterFirst.subscriptionStatus).toBe('active');
  });
});

describe('Card change + recovery (two tokens)', () => {
  it('saves the new card and recovers a past_due tenant with an approved charge', async () => {
    await setTenant({
      plan: 'past_due', subscriptionStatus: 'past_due', active: true,
      mpCustomerId: 'cus_test', mpCardId: 'card_old',
      nextChargeAt: new Date(Date.now() - 1000), pastDueAt: new Date(),
    });
    mp.paymentStatus = 'approved';

    // Paso 1: guardar la tarjeta nueva (reemplaza la vieja). chargeRequired=true por mora.
    const save = await reqAs(ownerToken, 'POST', billingUrl('/card'), SAVE_BODY);
    expect(save.statusCode).toBe(200);
    expect(save.json().data.chargeRequired).toBe(true);

    // Paso 2: cobro de recuperación con CVV.
    const res = await reqAs(ownerToken, 'POST', billingUrl('/charge'), CHARGE_BODY);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('active');
    expect(res.json().data.recovered).toBe(true);

    const t = await getTenant();
    expect(t.mpCardId).toBe('card_test'); // tarjeta reemplazada
    expect(t.subscriptionStatus).toBe('active'); // recuperado
    expect(t.pastDueAt).toBeNull();
  });

  it('replaces the card without charging for an active tenant', async () => {
    await setTenant({
      plan: 'active', subscriptionStatus: 'active', active: true,
      mpCustomerId: 'cus_test', mpCardId: 'card_old',
      nextChargeAt: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
    });
    const save = await reqAs(ownerToken, 'POST', billingUrl('/card'), SAVE_BODY);
    expect(save.statusCode).toBe(200);
    expect(save.json().data.chargeRequired).toBe(false); // activo → no hay que cobrar

    const t = await getTenant();
    expect(t.mpCardId).toBe('card_test');
    expect(t.subscriptionStatus).toBe('active');
  });
});

describe('Webhook (topic payment) — 3DS/async confirmation', () => {
  function webhook(dataId: string) {
    return app.inject({
      method: 'POST',
      url: `/webhooks/mercadopago?data.id=${dataId}`,
      payload: { type: 'payment', data: { id: dataId } },
    });
  }

  it('activates the tenant when a pending payment is confirmed approved', async () => {
    await setTenant({
      plan: 'trial', subscriptionStatus: 'pending', active: true,
      mpCustomerId: 'cus_test', mpCardId: 'card_test', nextChargeAt: null,
    });
    mp.paymentStatus = 'approved';

    const res = await webhook('pay-3ds-ok');
    expect(res.statusCode).toBe(200);

    const t = await getTenant();
    expect(t.plan).toBe('active');
    expect(t.subscriptionStatus).toBe('active');
    expect(t.active).toBe(true);
  });

  it('confirmPayment ignores a payment without a matching tenant', async () => {
    mp.paymentStatus = 'approved';
    const original = tenantId;
    tenantId = '00000000-0000-0000-0000-000000000000'; // metadata apunta a un tenant inexistente
    await confirmPayment('pay-orphan', log);
    tenantId = original;
    // No lanza; nada que assert más allá de que no rompió.
    expect(true).toBe(true);
  });
});

describe('Billing cancel', () => {
  it('forbids cancel for non-owner roles', async () => {
    await setTenant({ plan: 'active', subscriptionStatus: 'active', active: true, mpCustomerId: 'cus_test' });
    const res = await reqAs(adminToken, 'POST', billingUrl('/cancel'));
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('INSUFFICIENT_ROLE');
  });

  it('cancels at period end keeping access until nextChargeAt', async () => {
    const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    await setTenant({
      plan: 'active', subscriptionStatus: 'active', active: true,
      mpCustomerId: 'cus_test', mpCardId: 'card_test', nextChargeAt: periodEnd,
    });
    const res = await reqAs(ownerToken, 'POST', billingUrl('/cancel'));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.accessUntil).toBe(periodEnd.toISOString());

    const t = await getTenant();
    expect(t.subscriptionStatus).toBe('canceled');
    expect(t.active).toBe(true); // conserva acceso
    expect(t.nextChargeAt).toBeNull(); // deja de cobrar
    expect(t.subscriptionEndsAt!.toISOString()).toBe(periodEnd.toISOString());
  });
});
