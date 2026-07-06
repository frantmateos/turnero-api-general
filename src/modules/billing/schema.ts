import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

// El frontend tokeniza la tarjeta in-page (Brick) y envía solo el card token
// de un solo uso; la tarjeta cruda nunca llega al backend. El payer_email sale
// del usuario autenticado.
export const SubscribeBody = Type.Object({
  cardToken: Type.String({ minLength: 1, maxLength: 128 }),
});

// `active`: MP autorizó la tarjeta en el alta y el acceso ya está habilitado.
// `pending`: MP sigue procesando la verificación; el webhook confirma luego y
// el frontend lo refleja vía polling del status.
export const SubscribeResponse = DataResponse(
  Type.Object({
    status: Type.Union([Type.Literal('active'), Type.Literal('pending')]),
  }),
);

export const UpdatePaymentMethodResponse = DataResponse(
  Type.Object({ ok: Type.Boolean() }),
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
