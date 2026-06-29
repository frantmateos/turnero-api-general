import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

export const SubscribeResponse = DataResponse(
  Type.Object({ checkoutUrl: Type.String() }),
);

export const CancelResponse = DataResponse(Type.Object({ ok: Type.Boolean() }));

export const SubscribeAuthorizedBody = Type.Object({
  cardTokenId: Type.String({ minLength: 1 }),
  // Email para los comprobantes de pago (campo del formulario). Opcional: si no
  // viene (o viene vacío), el backend usa el email del owner del tenant.
  payerEmail: Type.Optional(Type.String()),
});

export const SubscribeAuthorizedResponse = DataResponse(Type.Object({ ok: Type.Boolean() }));

export const UpdatePaymentMethodBody = Type.Object({
  cardTokenId: Type.String({ minLength: 1 }),
});

export const UpdatePaymentMethodResponse = DataResponse(Type.Object({ ok: Type.Boolean() }));

export const BillingStatusResponse = DataResponse(
  Type.Object({
    plan: Type.String(),
    subscriptionStatus: Nullable(Type.String()),
    trialEndsAt: Nullable(IsoDateTime),
    daysLeft: Type.Number(),
    gracePeriodEndsAt: Nullable(IsoDateTime),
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
