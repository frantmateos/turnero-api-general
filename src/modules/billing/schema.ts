import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

// El alta no lleva body: el pagador autoriza la suscripción en el checkout de
// MercadoPago y el payer_email sale del usuario autenticado.
// El backend crea una preapproval `pending` y devuelve el init_point del
// checkout de MP al que el frontend redirige para iniciar sesión y autorizar.
export const SubscribeResponse = DataResponse(
  Type.Object({ initPoint: Type.String() }),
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
