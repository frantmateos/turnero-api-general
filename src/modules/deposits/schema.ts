import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Money, Nullable } from '../../lib/schemas.js';

const DepositObject = Type.Object({
  id: Type.String({ format: 'uuid' }),
  appointmentId: Type.String({ format: 'uuid' }),
  provider: Type.String(),
  amount: Money,
  status: Type.String(),
  initPoint: Nullable(Type.String()),
  expiresAt: Nullable(IsoDateTime),
  paidAt: Nullable(IsoDateTime),
  createdAt: IsoDateTime,
});

export const DepositResponse = DataResponse(DepositObject);
export const DepositNullableResponse = DataResponse(Nullable(DepositObject));

export const ManualDepositBody = Type.Object({
  provider: Type.Union([Type.Literal('transfer'), Type.Literal('cash')]),
  amount: Type.Optional(Type.Number({ minimum: 0 })),
});

export const SendDepositBody = Type.Object({
  channel: Type.Union([Type.Literal('email'), Type.Literal('whatsapp')]),
});

export const OkResponse = DataResponse(Type.Object({ ok: Type.Boolean() }));
