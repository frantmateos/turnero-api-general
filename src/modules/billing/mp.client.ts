import { config } from '../../config/index.js';
import { AppError } from '../../lib/errors.js';
import { moduleLogger } from '../../lib/logger.js';

const log = moduleLogger('mp.client');

const MP_API = 'https://api.mercadopago.com';

// Estados posibles de un preapproval (suscripción) en MercadoPago.
export type PreapprovalStatus = 'pending' | 'authorized' | 'paused' | 'cancelled';

export interface Preapproval {
  id: string;
  status: PreapprovalStatus;
  initPoint: string | null;
  externalReference: string | null;
  payerEmail: string | null;
  nextPaymentDate: string | null;
}

interface RawPreapproval {
  id: string;
  status: PreapprovalStatus;
  init_point?: string | null;
  sandbox_init_point?: string | null;
  external_reference?: string | null;
  payer_email?: string | null;
  next_payment_date?: string | null;
}

function accessToken(): string {
  if (!config.mpAccessToken) {
    throw new AppError(500, 'MP_NOT_CONFIGURED', 'MercadoPago no está configurado');
  }
  return config.mpAccessToken;
}

// Envuelve una llamada a la API de MP. 4xx = error de negocio/config (se propaga
// el status); 5xx o red = 502 (MP caído). Nunca loguea tokens ni el body sensible.
async function mpFetch<T>(path: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${MP_API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken()}`,
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
  } catch (err) {
    log.error({ err, path }, 'Fallo de red hablando con MercadoPago');
    throw new AppError(502, 'MP_UNAVAILABLE', 'No pudimos contactar a MercadoPago');
  }

  const text = await res.text();
  const body = text ? (JSON.parse(text) as unknown) : null;

  if (!res.ok) {
    const message =
      (body as { message?: string } | null)?.message ?? `MercadoPago respondió ${res.status}`;
    log.warn({ path, status: res.status, mpMessage: message }, 'MercadoPago rechazó la operación');
    if (res.status >= 500) {
      throw new AppError(502, 'MP_UNAVAILABLE', 'MercadoPago no está disponible');
    }
    throw new AppError(502, 'MP_ERROR', `MercadoPago: ${message}`);
  }

  return body as T;
}

function normalize(raw: RawPreapproval): Preapproval {
  return {
    id: raw.id,
    status: raw.status,
    // sandbox_init_point aparece con credenciales de test; init_point en prod.
    initPoint: raw.init_point ?? raw.sandbox_init_point ?? null,
    externalReference: raw.external_reference ?? null,
    payerEmail: raw.payer_email ?? null,
    nextPaymentDate: raw.next_payment_date ?? null,
  };
}

interface CreatePendingInput {
  tenantId: string;
  payerEmail: string;
  backUrl: string;
  reason: string;
}

// Crea un preapproval en estado `pending` SIN card_token: MP devuelve un
// `init_point` al que redirigir; el pagador carga la tarjeta en el sitio de MP.
export async function createPendingSubscription(input: CreatePendingInput): Promise<Preapproval> {
  const raw = await mpFetch<RawPreapproval>('/preapproval', {
    method: 'POST',
    body: JSON.stringify({
      reason: input.reason,
      external_reference: input.tenantId,
      payer_email: input.payerEmail,
      back_url: input.backUrl,
      status: 'pending',
      auto_recurring: {
        frequency: 1,
        frequency_type: 'months',
        transaction_amount: config.mpPlanAmountArs,
        currency_id: 'ARS',
      },
    }),
  });
  return normalize(raw);
}

export async function getSubscription(preapprovalId: string): Promise<Preapproval> {
  const raw = await mpFetch<RawPreapproval>(`/preapproval/${preapprovalId}`, { method: 'GET' });
  return normalize(raw);
}

export async function cancelSubscription(preapprovalId: string): Promise<void> {
  await mpFetch<RawPreapproval>(`/preapproval/${preapprovalId}`, {
    method: 'PUT',
    body: JSON.stringify({ status: 'cancelled' }),
  });
}
