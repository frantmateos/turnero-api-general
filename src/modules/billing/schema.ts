import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

export const SubscribeResponse = DataResponse(
  Type.Object({ checkoutUrl: Type.String() }),
);

export const CancelResponse = DataResponse(Type.Object({ ok: Type.Boolean() }));

export const BillingStatusResponse = DataResponse(
  Type.Object({
    plan: Type.String(),
    subscriptionStatus: Nullable(Type.String()),
    trialEndsAt: Nullable(IsoDateTime),
    daysLeft: Type.Number(),
  }),
);
