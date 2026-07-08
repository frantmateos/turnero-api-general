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

export interface CreateSubscriptionInput {
  tenantId: string;
  email: string;
  cardToken: string;
  amount: number;
  deviceId?: string;
  identification?: Identification;
  payerFirstName?: string;
  payerLastName?: string;
  idempotencyKey: string;
}

export interface CreateSubscriptionResult extends ChargeResult {
  customerId: string;
  cardId: string;
  cardInfo: CardInfo;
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

export interface ReplaceCardInput {
  customerId: string | null; // null si el tenant nunca tuvo customer
  email: string;
  cardToken: string;
}

export interface ReplaceCardResult {
  customerId: string;
  cardId: string;
  cardInfo: CardInfo;
}

export interface BillingProvider {
  // Alta: guarda la tarjeta bajo el customer y cobra el primer período (CIT).
  createSubscription(input: CreateSubscriptionInput): Promise<CreateSubscriptionResult>;
  // Cobro recurrente (MIT) con la tarjeta guardada.
  chargeRecurring(input: ChargeRecurringInput): Promise<ChargeResult>;
  // Guarda una tarjeta nueva y devuelve su id (para cambio de tarjeta).
  replaceCard(input: ReplaceCardInput): Promise<ReplaceCardResult>;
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
//
// Flujo del alta: guardamos la tarjeta (consume el token del front y nos deja el
// card_id para los MIT futuros) y cobramos el primer período con un token
// generado desde la tarjeta guardada, enviando device_id + DNI + additional_info
// para el score antifraude.
// ⓘ Verificar en Fase 0/testing: (1) que guardar la tarjeta consume el token del
// front, (2) que la cuenta permite tokenizar la tarjeta guardada sin CVV para el
// cobro. Si el primer cobro necesitara CVV/3DS interactivo, se ajusta a un token
// CIT directo (dos tokens desde el front).
export const mpPaymentsProvider: BillingProvider = {
  async createSubscription(input) {
    const customer = await getOrCreateCustomer(input.email);
    const card = await saveCard(customer.id, input.cardToken);
    const chargeToken = await createCardTokenFromSaved(card.id);

    const payment = await createPayment({
      amount: input.amount,
      token: chargeToken,
      description: 'Kangu - Plan mensual',
      customerId: customer.id,
      payerEmail: input.email,
      identification: input.identification,
      payerFirstName: input.payerFirstName,
      payerLastName: input.payerLastName,
      idempotencyKey: input.idempotencyKey,
      deviceId: input.deviceId,
      enable3ds: true,
      externalReference: input.tenantId,
      metadata: { tenant_id: input.tenantId, kind: 'initial' },
    });

    return {
      ...toChargeResult(payment),
      customerId: customer.id,
      cardId: card.id,
      cardInfo: cardInfoOf(card),
    };
  },

  async chargeRecurring(input) {
    // MIT: sin device_id ni 3DS (cobro sin interacción del titular).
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

  async replaceCard(input) {
    const customer = input.customerId
      ? { id: input.customerId }
      : await getOrCreateCustomer(input.email);
    const card = await saveCard(customer.id, input.cardToken);
    return { customerId: customer.id, cardId: card.id, cardInfo: cardInfoOf(card) };
  },
};

// Helper para borrar la tarjeta vieja al reemplazarla (best-effort; lo llama el
// service tras confirmar la nueva).
export async function removeOldCard(customerId: string, cardId: string): Promise<void> {
  await deleteCard(customerId, cardId);
}
