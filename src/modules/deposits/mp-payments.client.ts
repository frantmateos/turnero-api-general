import { randomUUID } from 'node:crypto';
import { AppError } from '../../lib/errors.js';
import { moduleLogger } from '../../lib/logger.js';

const log = moduleLogger('mp-deposits');

const MP_BASE_URL = 'https://api.mercadopago.com';

function sanitizePath(path: string): string {
  return path
    .replace(/(\/payments\/)[^/?]+/, '$1:id')
    .replace(/(\/preferences\/)[^/?]+/, '$1:id');
}

// Wrapper de fetch hacia la API de MP usando el access_token DEL TENANT (OAuth
// Connect): el cobro entra en la cuenta del tenant. A diferencia del cliente de
// billing (que usa el token de plataforma de env), acá el token se pasa por
// parámetro en cada llamada.
async function mpFetch<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  let res: Response;
  try {
    res = await fetch(`${MP_BASE_URL}${path}`, {
      ...init,
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    });
  } catch (err) {
    log.error({ err, method, op: sanitizePath(path) }, 'Error de red llamando a MercadoPago');
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const meta = { status: res.status, method, op: sanitizePath(path), mpMessage: extractMpMessage(body) };
    if (res.status >= 500) log.error(meta, 'Respuesta 5xx de MercadoPago');
    else log.warn(meta, 'Respuesta no-ok de MercadoPago');
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }
  return (await res.json()) as T;
}

function extractMpMessage(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { message?: string; cause?: Array<{ code?: string | number }> };
    const code = parsed.cause?.[0]?.code;
    return [parsed.message, code != null ? `code=${code}` : undefined].filter(Boolean).join(' ') || undefined;
  } catch {
    return undefined;
  }
}

export interface MpPreference {
  id: string;
  init_point?: string;
  [key: string]: unknown;
}

export interface MpPaymentDetail {
  id: number;
  status?: string; // approved | pending | in_process | rejected | refunded | cancelled
  status_detail?: string;
  external_reference?: string;
  transaction_amount?: number;
  [key: string]: unknown;
}

export interface CreatePreferenceInput {
  amount: number;
  title: string;
  externalReference: string;
  notificationUrl: string;
  backUrl: string;
  expiresAtIso: string;
}

// Crea una preferencia de Checkout Pro y devuelve el init_point (link de pago
// hosteado). `marketplace_fee: 0` en V1 (la plata va entera al tenant); es
// activable después para cobrar comisión de plataforma sin cambiar el flujo.
export async function createPreference(token: string, input: CreatePreferenceInput): Promise<MpPreference> {
  const pref = await mpFetch<MpPreference>(token, '/checkout/preferences', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': randomUUID() },
    body: JSON.stringify({
      items: [{ title: input.title, quantity: 1, unit_price: input.amount, currency_id: 'ARS' }],
      external_reference: input.externalReference,
      notification_url: input.notificationUrl,
      back_urls: { success: input.backUrl, pending: input.backUrl, failure: input.backUrl },
      // auto_return exige que back_urls.success sea una URL pública válida; con un
      // back_url localhost (dev) MP la rechaza. Solo lo pedimos cuando es https
      // (producción, o un back_url tuneleado): en local el comprador vuelve al
      // sitio manualmente, el pago y el webhook igual se procesan.
      ...(input.backUrl.startsWith('https://') ? { auto_return: 'approved' } : {}),
      expires: true,
      expiration_date_to: input.expiresAtIso,
      marketplace_fee: 0,
    }),
  });
  if (!pref.init_point) {
    log.error({ preferenceId: pref.id, op: '/checkout/preferences' }, 'MP no devolvió init_point');
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }
  return pref;
}

export function getPayment(token: string, paymentId: string | number): Promise<MpPaymentDetail> {
  return mpFetch<MpPaymentDetail>(token, `/v1/payments/${paymentId}`, { method: 'GET' });
}

// Busca pagos por external_reference (para conciliar señas cuyo webhook se
// perdió: no tenemos el payment id, pero sí el external_reference que pusimos en
// la preferencia). Devuelve los resultados más recientes primero.
export async function searchPaymentsByExternalReference(
  token: string,
  externalReference: string,
): Promise<MpPaymentDetail[]> {
  const params = new URLSearchParams({
    external_reference: externalReference,
    sort: 'date_created',
    criteria: 'desc',
  });
  const res = await mpFetch<{ results?: MpPaymentDetail[] }>(
    token,
    `/v1/payments/search?${params.toString()}`,
    { method: 'GET' },
  );
  return res.results ?? [];
}

// Reembolso total (sin amount) o parcial (con amount). Idempotente vía
// X-Idempotency-Key.
export function refundPayment(
  token: string,
  paymentId: string | number,
  amount?: number,
): Promise<unknown> {
  return mpFetch(token, `/v1/payments/${paymentId}/refunds`, {
    method: 'POST',
    headers: { 'X-Idempotency-Key': randomUUID() },
    body: JSON.stringify(amount != null ? { amount } : {}),
  });
}
