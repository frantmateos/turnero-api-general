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
  // URL del checkout hosteado de MP al que se redirige al pagador cuando la
  // preapproval se crea en `pending` sin card_token. El pagador carga la
  // tarjeta en el sitio de MP (la app nunca la ve). Doc: "Subscriptions without
  // associated plan / pending payments".
  init_point?: string;
  // También expuesto en referencia y en el flujo del sandbox.
  external_reference?: string;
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
  external_reference?: string;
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

// Crea una suscripción (preapproval) en `pending` SIN card_token y devuelve el
// `init_point`: el pagador se redirige al checkout hosteado de MercadoPago y
// carga la tarjeta allá (la app nunca ve ni un token de tarjeta). Esto evita el
// rechazo sistemático del antifraude que sufre la autorización server-to-server
// con card_token. El débito recurrente (auto_recurring mensual) queda asociado a
// la tarjeta que el pagador cargue en MP; cada cobro se confirma por webhook.
//
// `payer_email` es OBLIGATORIO y MP exige que el email con el que el pagador
// complete el checkout (logueado o como invitado) coincida exactamente con este
// valor; si no coincide, MP cancela. Por eso el email lo indica el propio
// pagador (puede diferir del email de su cuenta mikangu).
//
// Doc oficial (verificado):
//   https://www.mercadopago.com.ar/developers/en/reference/subscriptions/_preapproval/post
//   https://www.mercadopago.com.br/developers/en/docs/subscriptions/integration-configuration/subscription-no-associated-plan/pending-payments
export async function createPendingSubscription(
  tenantId: string,
  payerEmail: string,
): Promise<{ subscriptionId: string; initPoint: string; status: MpPreapprovalStatus }> {
  const sub = await mpFetch<MpPreapproval>('/preapproval', {
    method: 'POST',
    // Clave de idempotencia única por intento: evita preapprovals duplicadas si
    // la request se reintenta (timeout/red).
    headers: { 'X-Idempotency-Key': randomUUID() },
    body: JSON.stringify({
      reason: 'mikangu - Plan mensual',
      auto_recurring: {
        frequency: 1,
        frequency_type: 'months',
        transaction_amount: PLAN_AMOUNT_ARS,
        currency_id: 'ARS',
      },
      back_url: `${config.appUrl}/${tenantId}/settings/billing?from=mp`,
      payer_email: payerEmail,
      external_reference: tenantId,
      status: 'pending',
      // Sin card_token_id: el medio de pago se define en el checkout hosteado.
    }),
  });

  if (!sub.init_point) {
    // Sin init_point no hay a dónde redirigir al pagador: es un error de
    // integración (o de la respuesta de MP), no un rechazo de tarjeta.
    log.error({ subscriptionId: sub.id, op: '/preapproval' }, 'MP no devolvió init_point en la preapproval pending');
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }

  return { subscriptionId: sub.id, initPoint: sub.init_point, status: sub.status };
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
