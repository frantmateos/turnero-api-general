import { config } from '../../config/index.js';
import { AppError } from '../../lib/errors.js';

const MP_BASE_URL = 'https://api.mercadopago.com';
const PLAN_AMOUNT_ARS = 50000;

// Estados posibles de una suscripción (preapproval) en MercadoPago.
export type MpPreapprovalStatus = 'pending' | 'authorized' | 'paused' | 'cancelled';

export interface MpPreapproval {
  id: string;
  status: MpPreapprovalStatus;
  payer_email?: string;
  init_point?: string;
  [key: string]: unknown;
}

// Wrapper de fetch hacia la API de MP. Resuelve el token desde el entorno,
// agrega headers de auth y normaliza los errores (de red o de la API) a un
// AppError interno, logueando el detalle de MP para diagnóstico.
async function mpFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = config.mpAccessToken;
  if (!token) {
    throw new AppError(500, 'MP_NOT_CONFIGURED', 'MercadoPago no está configurado');
  }

  let res: Response;
  try {
    res = await fetch(`${MP_BASE_URL}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    });
  } catch (err) {
    console.error('[mp] Error de red llamando a MercadoPago:', err);
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(`[mp] Respuesta ${res.status} de MercadoPago (${path}):`, body);
    console.error(`[mp] Error ${res.status} en ${path}: ${body}`);
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }

  return (await res.json()) as T;
}

// Crea una suscripción (preapproval) en estado pending y devuelve el punto de
// checkout al que el frontend debe redirigir al usuario.
export async function createSubscription(
  tenantId: string,
  payerEmail: string,
): Promise<{ subscriptionId: string; initPoint: string }> {
  const sub = await mpFetch<MpPreapproval>('/preapproval', {
    method: 'POST',
    body: JSON.stringify({
      reason: 'Kangu - Plan mensual',
      auto_recurring: {
        frequency: 1,
        frequency_type: 'months',
        transaction_amount: PLAN_AMOUNT_ARS,
        currency_id: 'ARS',
      },
      back_url: `${config.appUrl}/${tenantId}/settings/billing`,
      payer_email: payerEmail,
      status: 'pending',
    }),
  });

  if (!sub.init_point) {
    console.error('[mp] preapproval creado sin init_point:', sub.id);
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }

  return { subscriptionId: sub.id, initPoint: sub.init_point };
}

// Consulta el estado actual de una suscripción en MP.
export async function getSubscription(mpSubscriptionId: string): Promise<MpPreapproval> {
  return mpFetch<MpPreapproval>(`/preapproval/${mpSubscriptionId}`, { method: 'GET' });
}

// Cancela una suscripción activa en MP.
export async function cancelSubscription(mpSubscriptionId: string): Promise<MpPreapproval> {
  return mpFetch<MpPreapproval>(`/preapproval/${mpSubscriptionId}`, {
    method: 'PUT',
    body: JSON.stringify({ status: 'cancelled' }),
  });
}
