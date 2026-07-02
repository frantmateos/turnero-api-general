import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

// El frontend tokeniza la tarjeta con el Brick y envía el card token (de un solo
// uso) más el email ingresado por el pagador, que se usa como payer_email de la
// preapproval. El backend nunca recibe datos crudos de la tarjeta.
export const SubscribeRequest = Type.Object({
  cardToken: Type.String({ minLength: 1 }),
  payerEmail: Type.String({ format: 'email', minLength: 1 }),
});

export const SubscribeResponse = DataResponse(
  Type.Object({ status: Type.Union([Type.Literal('active'), Type.Literal('pending')]) }),
);

export const CancelResponse = DataResponse(Type.Object({ ok: Type.Boolean() }));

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
