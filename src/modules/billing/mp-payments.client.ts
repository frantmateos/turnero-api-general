import { randomUUID } from 'node:crypto';
import { config } from '../../config/index.js';
import { AppError } from '../../lib/errors.js';
import { moduleLogger } from '../../lib/logger.js';

// Cliente de la API de Pagos de MercadoPago (`/v1/payments`, Customers & Cards).
// Modelo "cobro propio": guardamos la tarjeta en MP (customer + card) y nosotros
// disparamos cada cobro (CIT en el alta, MIT recurrente desde el cron). El PAN
// nunca toca nuestros servers: el token lo genera el SDK client-side, y las
// tarjetas guardadas viven en MP (nosotros guardamos customer_id/card_id).
//
// Docs (verificado vía MCP):
//   /v1/customers                 → https://www.mercadopago.com.ar/developers/es/reference/online-payments/checkout-api-payments/customers/create-customer/post
//   /v1/customers/{id}/cards      → .../cards/save-card/post
//   /v1/payments                  → .../checkout-api-payments/create-payment/post

const log = moduleLogger('mp-payments');
const MP_BASE_URL = 'https://api.mercadopago.com';

// Enmascara ids sensibles en el path para no loguear tokens ni ids de tarjeta.
function sanitizePath(path: string): string {
  return path
    .replace(/(\/card_tokens\/)[^/?]+/, '$1:id')
    .replace(/(\/customers\/)[^/?]+/, '$1:id')
    .replace(/(\/cards\/)[^/?]+/, '$1:id')
    .replace(/(\/payments\/)[^/?]+/, '$1:id');
}

// Extrae el mensaje de error de MP (message/cause) sin loguear el body crudo.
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
  // Clave de idempotencia (obligatoria en cobros para no duplicar ante reintentos).
  idempotencyKey?: string;
  // Huella de dispositivo (antifraude) para el primer cobro (CIT).
  deviceId?: string;
}

async function mpFetch<T>(path: string, init: RequestInit = {}, opts: MpFetchOptions = {}): Promise<T> {
  const token = config.mpAccessToken;
  if (!token) {
    throw new AppError(500, 'MP_NOT_CONFIGURED', 'MercadoPago no está configurado');
  }

  const method = (init.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...(opts.idempotencyKey ? { 'X-Idempotency-Key': opts.idempotencyKey } : {}),
    // MP lee la huella de dispositivo de este header para el scoring antifraude.
    ...(opts.deviceId ? { 'X-meli-session-id': opts.deviceId } : {}),
    ...((init.headers as Record<string, string>) ?? {}),
  };

  let res: Response;
  try {
    res = await fetch(`${MP_BASE_URL}${path}`, {
      ...init,
      signal: AbortSignal.timeout(10_000),
      headers,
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

  // 204/empty (p. ej. DELETE de tarjeta) → no hay body que parsear.
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ─── Tipos ──────────────────────────────────────────────────────────────────

export interface MpCustomer {
  id: string;
  email?: string;
  [key: string]: unknown;
}

export interface MpCard {
  id: string;
  last_four_digits?: string;
  expiration_month?: number;
  expiration_year?: number;
  payment_method?: { id?: string };
  issuer?: { id?: number };
  [key: string]: unknown;
}

export interface MpPayment {
  id: number;
  status?: string; // approved | rejected | in_process | pending | authorized | cancelled | ...
  status_detail?: string; // cc_rejected_insufficient_amount | accredited | pending_challenge | ...
  payment_method_id?: string;
  card?: { last_four_digits?: string; expiration_month?: number; expiration_year?: number };
  // Presente cuando MP pide un challenge 3DS (status in_process / pending_challenge).
  three_ds_info?: { external_resource_url?: string; creq?: string };
  // Metadata que enviamos al crear el pago (tenant_id, kind) para el webhook.
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

// Datos no sensibles de la tarjeta para persistir/mostrar.
export interface CardInfo {
  brand: string | null;
  lastFour: string | null;
  expMonth: number | null;
  expYear: number | null;
}

export function cardInfoOf(card: MpCard): CardInfo {
  return {
    brand: card.payment_method?.id ?? null,
    lastFour: card.last_four_digits ?? null,
    expMonth: card.expiration_month ?? null,
    expYear: card.expiration_year ?? null,
  };
}

// ─── Customers & Cards ────────────────────────────────────────────────────────

// Busca un customer por email (evita duplicados al crear).
export async function searchCustomerByEmail(email: string): Promise<MpCustomer | null> {
  const res = await mpFetch<{ results?: MpCustomer[] }>(
    `/v1/customers/search?email=${encodeURIComponent(email)}`,
    { method: 'GET' },
  );
  return res.results?.[0] ?? null;
}

// Devuelve el customer del pagador, creándolo si no existe. Un customer por email.
export async function getOrCreateCustomer(email: string): Promise<MpCustomer> {
  const existing = await searchCustomerByEmail(email);
  if (existing) return existing;
  return mpFetch<MpCustomer>('/v1/customers', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

// Guarda una tarjeta (token de un solo uso) bajo el customer. MP la almacena; a
// nosotros nos devuelve el card_id + datos no sensibles.
export async function saveCard(customerId: string, cardToken: string): Promise<MpCard> {
  return mpFetch<MpCard>(`/v1/customers/${customerId}/cards`, {
    method: 'POST',
    body: JSON.stringify({ token: cardToken }),
  });
}

// Elimina una tarjeta guardada (best-effort al reemplazarla).
export async function deleteCard(customerId: string, cardId: string): Promise<void> {
  await mpFetch<void>(`/v1/customers/${customerId}/cards/${cardId}`, { method: 'DELETE' });
}

// Genera un token efímero desde una tarjeta guardada para el cobro recurrente
// (MIT, sin interacción del titular → sin CVV). ⓘ Verificar en Fase 0/testing que
// la cuenta permite tokenizar sin CVV para MIT; si exigiera CVV, el modelo MIT no
// es viable server-side (no se puede guardar el CVV por PCI).
export async function createCardTokenFromSaved(cardId: string): Promise<string> {
  const res = await mpFetch<{ id: string }>('/v1/card_tokens', {
    method: 'POST',
    body: JSON.stringify({ card_id: cardId }),
  });
  return res.id;
}

// ─── Pagos ────────────────────────────────────────────────────────────────────

export interface CreatePaymentInput {
  amount: number;
  token: string; // token de la tarjeta (recién tokenizada en el alta, o desde la guardada)
  description: string;
  customerId: string;
  payerEmail: string;
  // Identificación del pagador (DNI) — enriquece el score antifraude.
  identification?: { type: string; number: string };
  // Datos extra del pagador para additional_info (nombre, teléfono).
  payerFirstName?: string;
  payerLastName?: string;
  // Clave de idempotencia: fija por (tenant, período) para no duplicar cobros.
  idempotencyKey: string;
  // Huella de dispositivo (solo primer cobro CIT).
  deviceId?: string;
  // Habilita 3DS (solo primer cobro CIT; los MIT están exentos).
  enable3ds?: boolean;
  // Referencia externa (tenantId) — para conciliación/reporte y checklist de MP.
  externalReference?: string;
  // Para reconciliación (tenantId, período).
  metadata?: Record<string, unknown>;
}

// Crea un pago con tarjeta. Captura directa (un solo paso). Con `enable3ds` MP
// puede devolver status `in_process` + `three_ds_info` (challenge) → el front lo
// resuelve y el webhook confirma. `binary_mode` queda en false para permitir ese
// pending del challenge.
export async function createPayment(input: CreatePaymentInput): Promise<MpPayment> {
  const body: Record<string, unknown> = {
    transaction_amount: input.amount,
    token: input.token,
    installments: 1,
    description: input.description,
    binary_mode: false,
    // Aparece en el resumen de la tarjeta del pagador → menos disputas
    // "no reconozco este cargo".
    statement_descriptor: 'KANGU',
    ...(input.externalReference ? { external_reference: input.externalReference } : {}),
    payer: {
      type: 'customer',
      id: input.customerId,
      email: input.payerEmail,
      ...(input.identification ? { identification: input.identification } : {}),
    },
    additional_info: {
      items: [
        {
          id: 'kangu-plan',
          title: 'Kangu - Plan mensual',
          description: 'Suscripción mensual a Kangu',
          category_id: 'services',
          quantity: 1,
          unit_price: input.amount,
        },
      ],
      ...(input.payerFirstName || input.payerLastName
        ? { payer: { first_name: input.payerFirstName ?? '', last_name: input.payerLastName ?? '' } }
        : {}),
    },
    ...(input.enable3ds ? { three_d_secure_mode: 'optional' } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };

  return mpFetch<MpPayment>(
    '/v1/payments',
    { method: 'POST', body: JSON.stringify(body) },
    { idempotencyKey: input.idempotencyKey, deviceId: input.deviceId },
  );
}

// Relee un pago para confirmar su estado real (usado por el webhook y la
// conciliación). Devuelve status + status_detail para la máquina de estados.
export async function getPaymentById(paymentId: string | number): Promise<MpPayment> {
  return mpFetch<MpPayment>(`/v1/payments/${paymentId}`, { method: 'GET' });
}

// Genera una clave de idempotencia única (para casos sin clave determinística).
export function newIdempotencyKey(): string {
  return randomUUID();
}
