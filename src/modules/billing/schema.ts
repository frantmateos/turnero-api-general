import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

// Modelo "cobro propio" con dos tokens (Secure Fields). El frontend tokeniza la
// tarjeta in-app dos veces desde la misma carga: tokenA para guardar la tarjeta
// (paso 1) y tokenB (tarjeta guardada + CVV) para cobrar (paso 2). La tarjeta
// cruda nunca llega al backend.

// Paso 1 — guardar/reemplazar la tarjeta bajo el customer.
export const SaveCardBody = Type.Object({
  cardToken: Type.String({ minLength: 1, maxLength: 128 }),
});

// `chargeRequired`: hace falta el paso 2 (alta o recuperación de mora). Si es
// false, era un cambio de tarjeta de un tenant activo y ya quedó listo.
export const SaveCardResponse = DataResponse(
  Type.Object({ cardId: Type.String(), chargeRequired: Type.Boolean() }),
);

// Paso 2 — cobrar con la tarjeta guardada + CVV. Se envía el device_id (huella
// antifraude) y el DNI del pagador (enriquece el score).
export const ChargeBody = Type.Object({
  chargeToken: Type.String({ minLength: 1, maxLength: 128 }),
  deviceId: Type.Optional(Type.String({ maxLength: 256 })),
  dni: Type.Optional(Type.String({ maxLength: 20 })),
});

// `active`: el cobro aprobó y el acceso ya está habilitado.
// `pending`: el pago quedó en proceso; el webhook confirma y el frontend lo
// refleja vía polling del status.
// `rejected`: la tarjeta fue rechazada (resultado de negocio, no error de API).
// `recovered`: en una recuperación de mora, indica si el cobro reactivó el acceso.
export const ChargeResponse = DataResponse(
  Type.Object({
    status: Type.Union([Type.Literal('active'), Type.Literal('pending'), Type.Literal('rejected')]),
    recovered: Type.Boolean(),
    threeDsUrl: Type.Optional(Nullable(Type.String())),
  }),
);

export const CancelResponse = DataResponse(
  Type.Object({ ok: Type.Boolean(), accessUntil: Nullable(IsoDateTime) }),
);

export const BillingStatusResponse = DataResponse(
  Type.Object({
    plan: Type.String(),
    subscriptionStatus: Nullable(Type.String()),
    trialEndsAt: Nullable(IsoDateTime),
    daysLeft: Type.Number(),
    gracePeriodEndsAt: Nullable(IsoDateTime),
    subscriptionEndsAt: Nullable(IsoDateTime),
    planAmount: Type.Number(),
    graceDays: Type.Number(),
    paymentMethod: Nullable(
      Type.Object({
        brand: Nullable(Type.String()),
        lastFour: Nullable(Type.String()),
        expMonth: Nullable(Type.Integer()),
        expYear: Nullable(Type.Integer()),
      }),
    ),
  }),
);
