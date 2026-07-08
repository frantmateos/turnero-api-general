import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

// Modelo "cobro propio": el frontend tokeniza la tarjeta in-app (Bricks) y envía
// el token de un solo uso + el device_id (huella antifraude) + el DNI del pagador
// (enriquece el score). La tarjeta cruda nunca llega al backend.
export const SubscribeBody = Type.Object({
  cardToken: Type.String({ minLength: 1, maxLength: 128 }),
  deviceId: Type.Optional(Type.String({ maxLength: 256 })),
  dni: Type.Optional(Type.String({ maxLength: 20 })),
});

// `active`: el primer cobro aprobó y el acceso ya está habilitado.
// `pending`: MP pide autenticación 3DS (`threeDsUrl`) o el pago quedó en proceso;
// el webhook confirma y el frontend lo refleja vía polling del status.
export const SubscribeResponse = DataResponse(
  Type.Object({
    status: Type.Union([Type.Literal('active'), Type.Literal('pending')]),
    threeDsUrl: Type.Optional(Nullable(Type.String())),
  }),
);

// El cambio de tarjeta guarda la nueva y, si estaba en mora, intenta recuperar el
// cobro de inmediato (`recovered`).
export const UpdatePaymentMethodResponse = DataResponse(
  Type.Object({ ok: Type.Boolean(), recovered: Type.Boolean() }),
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
