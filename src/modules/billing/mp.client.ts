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
// Monto mensual del plan (ARS). Configurable por env (MP_PLAN_AMOUNT_ARS) para
// no volver a hardcodear un valor de prueba que termine cobrándose en prod.
const PLAN_AMOUNT_ARS = config.mpPlanAmountArs;

// Estados posibles de una suscripción (preapproval) en MercadoPago.
export type MpPreapprovalStatus = 'pending' | 'authorized' | 'paused' | 'cancelled';

export interface MpPreapproval {
  id: string;
  status: MpPreapprovalStatus;
  payer_email?: string;
  // Fecha del próximo cobro programado = fin del período ya pagado. Se usa para
  // conservar el acceso hasta esa fecha cuando el tenant cancela.
  next_payment_date?: string;
  // Resumen de cobros de la suscripción. MP tarda unos minutos en correr
  // next_payment_date tras un débito; charged_quantity/last_charged_date
  // permiten saber si hubo un período pagado aunque la fecha esté desfasada.
  summarized?: {
    charged_quantity?: number | null;
    last_charged_date?: string | null;
  };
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

interface MpFetchOptions {
  // Operaciones que asocian una tarjeta (crear/actualizar preapproval con
  // card_token_id): un 4xx de MP casi siempre es la tarjeta (rechazada, token
  // vencido, datos inválidos) → lo exponemos como 402 CARD_REJECTED accionable
  // para el usuario, en vez del 502 genérico.
  cardErrorAs402?: boolean;
}

// Wrapper de fetch hacia la API de MP. Resuelve el token desde el entorno,
// agrega headers de auth y normaliza los errores a un AppError interno,
// logueando el mensaje de MP para diagnóstico.
async function mpFetch<T>(
  path: string,
  init: RequestInit = {},
  opts: MpFetchOptions = {},
): Promise<T> {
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
    // Solo los 4xx que realmente hablan de la tarjeta/datos (400/402/422).
    // Un 401/403 acá es un problema de credenciales nuestras (token vencido o
    // rotado), no del pagador: debe salir como MP_API_ERROR para diagnosticarlo,
    // no como "tarjeta rechazada".
    if (opts.cardErrorAs402 && [400, 402, 422].includes(res.status)) {
      throw new AppError(
        402,
        'CARD_REJECTED',
        'La tarjeta fue rechazada. Verificá los datos o probá con otra tarjeta.',
      );
    }
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }

  return (await res.json()) as T;
}

// Crea una suscripción (preapproval) autorizada a partir de un card token
// generado in-page por el Brick: el débito recurrente queda asociado a esa
// tarjeta, sin cuenta de MercadoPago ni login del pagador. MP hace un cargo de
// verificación y devuelve `authorized` (o `pending` si sigue procesando); la
// confirmación definitiva de cada cobro llega por webhook. `payer_email` es
// referencia del pagador, no exige cuenta de MP con ese email.
export async function createSubscription(
  tenantId: string,
  payerEmail: string,
  cardTokenId: string,
): Promise<{ subscriptionId: string; status: MpPreapprovalStatus }> {
  const sub = await mpFetch<MpPreapproval>(
    '/preapproval',
    {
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
        card_token_id: cardTokenId,
        status: 'authorized',
      }),
    },
    { cardErrorAs402: true },
  );

  return { subscriptionId: sub.id, status: sub.status };
}

// Actualiza la tarjeta de una suscripción existente (y la re-autoriza si estaba
// past_due/paused). Reutiliza la MISMA preapproval: MP reintenta los cobros
// pendientes con la tarjeta nueva, y no quedan suscripciones huérfanas.
export async function updateSubscriptionCard(
  mpSubscriptionId: string,
  cardTokenId: string,
): Promise<{ id: string; status: MpPreapprovalStatus }> {
  const sub = await mpFetch<MpPreapproval>(
    `/preapproval/${mpSubscriptionId}`,
    {
      method: 'PUT',
      body: JSON.stringify({ card_token_id: cardTokenId, status: 'authorized' }),
    },
    { cardErrorAs402: true },
  );
  return { id: sub.id, status: sub.status };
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
