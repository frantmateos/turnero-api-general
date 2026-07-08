import {
  getOrCreateCustomer,
  saveCard,
  deleteCard,
  createCardTokenFromSaved,
  createPayment,
  cardInfoOf,
  type CardInfo,
  type MpPayment,
} from './mp-payments.client.js';

// Abstracción de proveedor de cobro. El core de billing (estados, gracia,
// dunning, gating, cron) es agnóstico; lo específico del proveedor (guardar
// tarjeta + cobrar) vive detrás de esta interfaz. Hoy: MpPaymentsProvider
// (Payments API, cobro propio). Futuro: MpHostedProvider (init_point), Payway.
//
// Modelo de dos tokens (verificado contra la regla de "stored credential" de MP):
// la transacción que ESTABLECE la credencial guardada debe ir autenticada (CVV o
// 3DS); recién los cobros siguientes (MIT) pueden ir sin CVV. Por eso el alta usa
// dos tokens generados de la misma carga de tarjeta en el front:
//   1) prepareCard(tokenA)  → guarda la tarjeta bajo el customer (card_id para MIT).
//   2) chargeCit(tokenB)    → cobra el 1er período con CVV SOBRE la tarjeta guardada
//                             (tokenB = createCardToken({card_id, securityCode})).
// Así el primer cobro queda autenticado y asociado a la tarjeta guardada → los
// MIT posteriores (createCardTokenFromSaved, sin CVV) son reconocidos.
// Doc MP "Recibir pagos con tarjetas guardadas": https://www.mercadopago.com.ar/developers/es/docs/checkout-api/payment-methods/receiving-payment-by-card

export type ChargeStatus = 'approved' | 'rejected' | 'in_process';

export interface ChargeResult {
  status: ChargeStatus;
  paymentId: string | null;
  statusDetail: string | null;
  // URL del challenge 3DS cuando el pago queda in_process esperando autenticación.
  threeDsUrl?: string | null;
}

export interface Identification {
  type: string; // p. ej. "DNI"
  number: string;
}

// Guardar la tarjeta bajo el customer (paso 1 del alta y del cambio de tarjeta).
export interface PrepareCardInput {
  email: string;
  cardToken: string; // token "completo" de la tarjeta (tokenA), un solo uso.
}

export interface PreparedCard {
  customerId: string;
  cardId: string;
  cardInfo: CardInfo;
}

// Cobro CIT sobre la tarjeta guardada, con CVV (paso 2 del alta / recuperación).
export interface ChargeCitInput {
  tenantId: string;
  customerId: string;
  email: string;
  // token generado en el front desde la tarjeta guardada + CVV (tokenB).
  chargeToken: string;
  amount: number;
  deviceId?: string;
  identification?: Identification;
  payerFirstName?: string;
  payerLastName?: string;
  idempotencyKey: string;
  // Marca la naturaleza del cobro para el webhook (alta vs recuperación de mora).
  metadataKind?: 'initial' | 'recurring';
}

export interface ChargeRecurringInput {
  tenantId: string;
  customerId: string;
  cardId: string;
  email: string;
  amount: number;
  identification?: Identification;
  idempotencyKey: string;
}

export interface BillingProvider {
  // Guarda la tarjeta bajo el customer y devuelve su id (alta paso 1 / cambio).
  prepareCard(input: PrepareCardInput): Promise<PreparedCard>;
  // Cobro CIT (con CVV) sobre la tarjeta guardada: alta paso 2 y recuperación.
  chargeCit(input: ChargeCitInput): Promise<ChargeResult>;
  // Cobro recurrente (MIT) con la tarjeta guardada, sin CVV.
  chargeRecurring(input: ChargeRecurringInput): Promise<ChargeResult>;
}

// Normaliza el status del pago de MP a nuestros tres estados.
function normalizeStatus(payment: MpPayment): ChargeStatus {
  switch (payment.status) {
    case 'approved':
      return 'approved';
    case 'rejected':
    case 'cancelled':
      return 'rejected';
    default:
      // in_process | pending | authorized → esperar confirmación (webhook).
      return 'in_process';
  }
}

export function normalizeChargeResult(payment: MpPayment): ChargeResult {
  return toChargeResult(payment);
}

function toChargeResult(payment: MpPayment): ChargeResult {
  return {
    status: normalizeStatus(payment),
    paymentId: payment.id != null ? String(payment.id) : null,
    statusDetail: payment.status_detail ?? null,
    threeDsUrl: payment.three_ds_info?.external_resource_url ?? null,
  };
}

// ─── Implementación: MercadoPago Payments API ─────────────────────────────────
export const mpPaymentsProvider: BillingProvider = {
  async prepareCard(input) {
    const customer = await getOrCreateCustomer(input.email);
    const card = await saveCard(customer.id, input.cardToken);
    return { customerId: customer.id, cardId: card.id, cardInfo: cardInfoOf(card) };
  },

  async chargeCit(input) {
    // Cobro CIT (titular presente): habilitamos 3DS (`three_d_secure_mode:
    // 'optional'`) además del CVV. Con "optional" MP solo lanza el challenge
    // cuando su motor de riesgo lo necesita (los cobros de bajo riesgo aprueban
    // directo, sin fricción); cuando lo lanza, la autenticación del titular es la
    // señal antifraude más fuerte y suele dar vuelta un `cc_rejected_high_risk`.
    // Si queda in_process + three_ds_info, el front redirige al challenge y el
    // webhook confirma. Se envía además device_id + DNI + additional_info.
    const payment = await createPayment({
      amount: input.amount,
      token: input.chargeToken,
      description: 'Kangu - Plan mensual',
      customerId: input.customerId,
      payerEmail: input.email,
      identification: input.identification,
      payerFirstName: input.payerFirstName,
      payerLastName: input.payerLastName,
      idempotencyKey: input.idempotencyKey,
      deviceId: input.deviceId,
      enable3ds: true,
      externalReference: input.tenantId,
      metadata: { tenant_id: input.tenantId, kind: input.metadataKind ?? 'initial' },
    });
    return toChargeResult(payment);
  },

  async chargeRecurring(input) {
    // MIT: token desde la tarjeta guardada sin CVV (cobro sin titular presente).
    const chargeToken = await createCardTokenFromSaved(input.cardId);
    const payment = await createPayment({
      amount: input.amount,
      token: chargeToken,
      description: 'Kangu - Plan mensual',
      customerId: input.customerId,
      payerEmail: input.email,
      identification: input.identification,
      idempotencyKey: input.idempotencyKey,
      enable3ds: false,
      externalReference: input.tenantId,
      metadata: { tenant_id: input.tenantId, kind: 'recurring' },
    });
    return toChargeResult(payment);
  },
};

// Helper para borrar la tarjeta vieja al reemplazarla (best-effort; lo llama el
// service tras confirmar la nueva).
export async function removeOldCard(customerId: string, cardId: string): Promise<void> {
  await deleteCard(customerId, cardId);
}
