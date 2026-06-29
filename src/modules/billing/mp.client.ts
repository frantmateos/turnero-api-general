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

// Datos no sensibles de un card token (los que PCI permite leer/guardar para
// mostrarle al cliente qué tarjeta usó). El token NO se persiste.
export interface MpCardToken {
  last_four_digits?: string;
  expiration_month?: number;
  expiration_year?: number;
  bin_attributes?: { brand?: { code?: string } };
  [key: string]: unknown;
}

// Traduce un error de tarjeta de MercadoPago (status_detail, mensaje o `cause`)
// a un código interno + un texto claro en español para mostrarle al pagador.
// Devuelve `null` cuando el body no parece un rechazo de tarjeta.
function mapMpCardError(body: string): { code: string; message: string } | null {
  let signal = body;
  try {
    const parsed = JSON.parse(body) as {
      message?: string;
      status_detail?: string;
      cause?: Array<{ code?: string | number; description?: string }>;
    };
    signal = [
      parsed.status_detail,
      parsed.message,
      parsed.cause?.[0]?.description,
      parsed.cause?.[0]?.code,
    ]
      .filter((v) => v != null)
      .join(' ');
  } catch {
    // El body no es JSON: usamos el texto crudo para el matching.
  }

  const s = signal.toLowerCase();
  const rules: Array<{ match: RegExp; code: string; message: string }> = [
    {
      match: /insufficient|fund/,
      code: 'MP_INSUFFICIENT_FUNDS',
      message: 'La tarjeta no tiene fondos suficientes. Probá con otra tarjeta.',
    },
    {
      match: /security_code|cvv/,
      code: 'MP_INVALID_SECURITY_CODE',
      message: 'El código de seguridad es inválido. Revisalo e intentá de nuevo.',
    },
    {
      match: /expired|expiration/,
      code: 'MP_CARD_EXPIRED',
      message: 'La tarjeta está vencida. Probá con otra tarjeta.',
    },
    {
      match: /call|authorize/,
      code: 'MP_CALL_FOR_AUTHORIZE',
      message: 'El banco necesita autorizar el pago. Comunicate con tu banco o usá otra tarjeta.',
    },
    {
      match: /disabled|inactive/,
      code: 'MP_CARD_DISABLED',
      message: 'La tarjeta está inhabilitada. Comunicate con tu banco o usá otra tarjeta.',
    },
    {
      match: /high_risk|fraud|blacklist/,
      code: 'MP_CARD_HIGH_RISK',
      message: 'El pago fue rechazado por seguridad. Probá con otra tarjeta o medio de pago.',
    },
    {
      match: /cc_val|validation|bad_filled|invalid|rejected/,
      code: 'MP_INVALID_CARD_DATA',
      message:
        'Los datos de la tarjeta son incorrectos. Revisá número, vencimiento y código de seguridad.',
    },
  ];

  const rule = rules.find((r) => r.match.test(s));
  if (rule) {
    return { code: rule.code, message: rule.message };
  }
  // 4xx sin señal reconocible pero proveniente de un cobro: rechazo genérico.
  return {
    code: 'MP_CARD_REJECTED',
    message: 'No pudimos procesar la tarjeta. Revisá los datos o probá con otra.',
  };
}

// Wrapper de fetch hacia la API de MP. Resuelve el token desde el entorno,
// agrega headers de auth y normaliza los errores a un AppError interno,
// logueando el detalle de MP para diagnóstico. Distingue los rechazos de
// tarjeta (4xx en cobros) de las fallas de comunicación (5xx o red).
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
    // No logueamos el body crudo ni el path con ids (puede traer datos de tarjeta
    // / card token). Solo status + path saneado.
    const meta = { status: res.status, method, op: sanitizePath(path) };
    if (res.status >= 500) {
      log.error(meta, 'Respuesta 5xx de MercadoPago');
    } else {
      log.warn(meta, 'Respuesta no-ok de MercadoPago');
    }

    // Un 4xx en una operación de cobro (POST/PUT preapproval) es un rechazo de
    // tarjeta: lo devolvemos como 400 con un mensaje accionable para el pagador.
    // Los GET (lookups del webhook) y los 5xx siguen siendo fallas de MP.
    if (res.status >= 400 && res.status < 500 && (method === 'POST' || method === 'PUT')) {
      const cardError = mapMpCardError(body);
      if (cardError) {
        throw new AppError(400, cardError.code, cardError.message);
      }
    }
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
      external_reference: tenantId,
      status: 'pending',
    }),
  });

  if (!sub.init_point) {
    log.error({ subscriptionId: sub.id }, 'preapproval creado sin init_point');
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }

  return { subscriptionId: sub.id, initPoint: sub.init_point };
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

// Lee los datos no sensibles de un card token (marca, últimos 4, vencimiento).
// El token sigue siendo de un solo uso: leerlo no lo consume, pero debe hacerse
// antes de usarlo en la suscripción.
export async function getCardToken(cardTokenId: string): Promise<MpCardToken> {
  return mpFetch<MpCardToken>(`/v1/card_tokens/${cardTokenId}`, { method: 'GET' });
}

// Crea una suscripción (preapproval) con tarjeta ya autorizada: no requiere
// redirección del usuario. MP cobra en ~1 hora para validar la tarjeta.
export async function createSubscriptionAuthorized(
  tenantId: string,
  payerEmail: string,
  cardTokenId: string,
): Promise<{ subscriptionId: string }> {
  const sub = await mpFetch<MpPreapproval>('/preapproval', {
    method: 'POST',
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

  return { subscriptionId: sub.id };
}

// Actualiza la tarjeta de una suscripción existente y la reactiva (para past_due / paused).
export async function updateSubscriptionCard(
  mpSubscriptionId: string,
  cardTokenId: string,
): Promise<MpPreapproval> {
  return mpFetch<MpPreapproval>(`/preapproval/${mpSubscriptionId}`, {
    method: 'PUT',
    body: JSON.stringify({ card_token_id: cardTokenId, status: 'authorized' }),
  });
}

// Cancela una suscripción activa en MP.
export async function cancelSubscription(mpSubscriptionId: string): Promise<MpPreapproval> {
  return mpFetch<MpPreapproval>(`/preapproval/${mpSubscriptionId}`, {
    method: 'PUT',
    body: JSON.stringify({ status: 'cancelled' }),
  });
}
