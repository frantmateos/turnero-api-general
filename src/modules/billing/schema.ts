import { Type } from '@sinclair/typebox';

const SubscriptionStatus = Type.Union([
  Type.Literal('pending'),
  Type.Literal('authorized'),
  Type.Literal('paused'),
  Type.Literal('cancelled'),
]);

// Body opcional: si no viene payerEmail, el backend usa el email del owner.
export const SubscribeBody = Type.Object({
  payerEmail: Type.Optional(Type.String({ format: 'email' })),
});

export const SubscribeResponse = Type.Object({
  data: Type.Object({
    status: SubscriptionStatus,
    initPoint: Type.Union([Type.String(), Type.Null()]),
  }),
});

export const BillingStatusResponse = Type.Object({
  data: Type.Object({
    subscriptionStatus: Type.Union([SubscriptionStatus, Type.Null()]),
    planAmount: Type.Integer(),
  }),
});

export const CancelResponse = Type.Object({
  data: Type.Object({ ok: Type.Boolean() }),
});
