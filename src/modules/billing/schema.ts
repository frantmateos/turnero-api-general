import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

// Checkout hosteado: el backend crea una preapproval `pending` en MP y devuelve
// el init_point al que el frontend redirige. La tarjeta la carga el pagador en el
// sitio de MP; la app nunca ve datos ni token de tarjeta.

// `payerEmail` (opcional) es el email con el que el pagador va a completar el
// checkout de MP — DEBE coincidir con el de su cuenta MP. Si no se envía, el
// backend usa el email de la cuenta mikangu del usuario.
export const SubscribeBody = Type.Object({
  payerEmail: Type.Optional(Type.String({ maxLength: 254 })),
});

// `pending`: se creó la preapproval y hay un `initPoint` al que redirigir.
// `active`: una pending en vuelo ya estaba autorizada y se activó (sin redirect).
export const SubscribeResponse = DataResponse(
  Type.Object({
    status: Type.Union([Type.Literal('pending'), Type.Literal('active')]),
    initPoint: Type.Optional(Nullable(Type.String())),
  }),
);

// Cambio de tarjeta: misma forma que subscribe (nueva pending en vuelo).
export const UpdatePaymentMethodResponse = SubscribeResponse;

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
