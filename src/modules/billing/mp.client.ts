import { randomUUID } from 'node:crypto';
import { config } from '../../config/index.js';
import { AppError } from '../../lib/errors.js';
import { moduleLogger } from '../../lib/logger.js';

const log = moduleLogger('mp');

// Enmascara identificadores en el path para no loguear card tokens ni ids de
// recursos sensibles (p. ej. /v1/card_tokens/abc -> /v1/card_tokens/:id).
function sanitizePath(path: string): string {
  return path
    .replace(/(\/card_tokens\/)[^/?]+/, '$1:id')
    .replace(/(\/preapproval\/)[^/?]+/, '$1:id')
    .replace(/(\/authorized_payments\/)[^/?]+/, '$1:id')
    .replace(/(\/payments\/)[^/?]+/, '$1:id');
}

const MP_BASE_URL = 'https://api.mercadopago.com';
const PLAN_AMOUNT_ARS = 500; // TODO: restaurar a 50000 — bajado temporalmente para prueba en producción

// Estados posibles de una suscripción (preapproval) en MercadoPago.
export type MpPreapprovalStatus = 'pending' | 'authorized' | 'paused' | 'cancelled';

export interface MpPreapproval {
  id: string;
  status: MpPreapprovalStatus;
  payer_email?: string;
  init_point?: string;
  [key: string]: unknown;
}

// Pago recurrente (factura) de una suscripción. `preapproval_id` enlaza con la
// suscripción; `payment.status` indica el resultado del cobro del período.
export interface MpAuthorizedPayment {
  id: string;
  preapproval_id?: string;
  status?: string; // scheduled | processed | recycling | cancelled
  payment?: { id?: number; status?: string; status_detail?: string };
  [key: string]: unknown;
}

// Pago individual (GET /v1/payments/:id). La tarjeta se tokeniza in-page y el
// backend solo recibe un card token (de un solo uso), nunca la tarjeta cruda:
// recuperamos los datos no sensibles para mostrar desde el pago confirmado.
// `payment_method_id` es el código de marca (visa/master/amex…).
export interface MpPayment {
  id: number;
  status?: string;
  payment_method_id?: string;
  card?: { last_four_digits?: string; expiration_month?: number; expiration_year?: number };
  [key: string]: unknown;
}

// Extrae el mensaje de error de MercadoPago para diagnóstico. Solo extraemos
// `message`/`cause` (no el body crudo) para no loguear datos sensibles. Un
// rechazo de tarjeta al crear la suscripción llega acá como error de MP; el
// mensaje ayuda a diagnosticar (p. ej. cc_rejected_high_risk vs datos inválidos).
// Devuelve undefined si el body no es JSON o no trae mensaje.
function extractMpMessage(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as {
      message?: string;
      cause?: Array<{ code?: string | number; description?: string }>;
    };
    const cause = parsed.cause?.[0];
    return (
      [parsed.message, cause?.description, cause?.code != null ? `code=${cause.code}` : undefined]
        .filter((v) => v != null)
        .join(' ') || undefined
    );
  } catch {
    return undefined;
  }
}

// Wrapper de fetch hacia la API de MP. Resuelve el token desde el entorno,
// agrega headers de auth y normaliza los errores a un AppError interno,
// logueando el mensaje de MP para diagnóstico.
async function mpFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = config.mpAccessToken;
  if (!token) {
    throw new AppError(500, 'MP_NOT_CONFIGURED', 'MercadoPago no está configurado');
  }

  const method = (init.method ?? 'GET').toUpperCase();

  let res: Response;
  try {
    res = await fetch(`${MP_BASE_URL}${path}`, {
      ...init,
      // Sin timeout, una conexión colgada de MP retiene el request del usuario
      // (y el webhook) indefinidamente. 10s cubre la latencia p99 de MP.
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
    // Logueamos status + path saneado + el mensaje de MP (no el body crudo ni el
    // path con ids) para poder diagnosticar errores de configuración/datos.
    const meta = { status: res.status, method, op: sanitizePath(path), mpMessage: extractMpMessage(body) };
    if (res.status >= 500) {
      log.error(meta, 'Respuesta 5xx de MercadoPago');
    } else {
      log.warn(meta, 'Respuesta no-ok de MercadoPago');
    }
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }

  return (await res.json()) as T;
}

// Crea una suscripción (preapproval) autorizada a partir de un card token
// generado por el frontend (Brick). La tarjeta se tokeniza in-page: el pagador
// NO necesita iniciar sesión en MercadoPago. Devuelve el id y el estado real
// devuelto por MP (`authorized` tras el cargo de verificación, o `pending`).
export async function createSubscription(
  tenantId: string,
  payerEmail: string,
  cardTokenId: string,
): Promise<{ subscriptionId: string; status: MpPreapprovalStatus }> {
  const sub = await mpFetch<MpPreapproval>('/preapproval', {
    method: 'POST',
    // Clave de idempotencia única por intento: evita preapprovals duplicadas si
    // la request se reintenta (timeout/red). Solo aplica a esta creación.
    headers: { 'X-Idempotency-Key': randomUUID() },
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
      card_token_id: cardTokenId,
      external_reference: tenantId,
      status: 'authorized',
    }),
  });

  return { subscriptionId: sub.id, status: sub.status };
}

// Actualiza la tarjeta de una suscripción existente y la deja autorizada. Se usa
// para reactivar tenants en past_due/paused sin crear una preapproval nueva
// (ahora es posible porque capturamos el card token in-page). Devuelve el estado
// real de la suscripción tras la actualización.
export async function updateSubscriptionCard(
  mpSubscriptionId: string,
  cardTokenId: string,
): Promise<MpPreapproval> {
  return mpFetch<MpPreapproval>(`/preapproval/${mpSubscriptionId}`, {
    method: 'PUT',
    body: JSON.stringify({ card_token_id: cardTokenId, status: 'authorized' }),
  });
}

// Consulta el estado actual de una suscripción en MP.
export async function getSubscription(mpSubscriptionId: string): Promise<MpPreapproval> {
  return mpFetch<MpPreapproval>(`/preapproval/${mpSubscriptionId}`, { method: 'GET' });
}

// Consulta un pago recurrente (authorized_payment) de una suscripción.
// Usado por el webhook para confirmar el resultado real del cobro del período.
export async function getAuthorizedPayment(
  authorizedPaymentId: string,
): Promise<MpAuthorizedPayment> {
  return mpFetch<MpAuthorizedPayment>(`/authorized_payments/${authorizedPaymentId}`, {
    method: 'GET',
  });
}

// Lee un pago confirmado para recuperar los datos no sensibles de la tarjeta
// (marca, últimos 4, vencimiento). El backend nunca ve la tarjeta cruda, así que
// esto se consulta tras el primer cobro recurrente para mostrarla al cliente.
export async function getPayment(paymentId: string | number): Promise<MpPayment> {
  return mpFetch<MpPayment>(`/v1/payments/${paymentId}`, { method: 'GET' });
}

// Cancela una suscripción activa en MP.
export async function cancelSubscription(mpSubscriptionId: string): Promise<MpPreapproval> {
  return mpFetch<MpPreapproval>(`/preapproval/${mpSubscriptionId}`, {
    method: 'PUT',
    body: JSON.stringify({ status: 'cancelled' }),
  });
}
