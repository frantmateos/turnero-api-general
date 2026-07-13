import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

// Checkout hosteado con plan asociado: el backend crea una preapproval `pending`
// asociada al plan de MP y devuelve el init_point al que el frontend redirige. El
// pagador inicia sesión (o continúa como invitado) y carga la tarjeta en el sitio
// de MP; la app nunca ve datos ni token de tarjeta ni pide el email del pagador.
// Por eso el alta/cambio de tarjeta no lleva body.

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
