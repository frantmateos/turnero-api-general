import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Money, Nullable } from '../../lib/schemas.js';

export const Treatment = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  description: Nullable(Type.String()),
  durationMinutes: Type.Integer(),
  price: Money,
  active: Type.Boolean(),
  createdAt: IsoDateTime,
});

export const TreatmentListResponse = DataResponse(Type.Array(Treatment));
export const TreatmentResponse = DataResponse(Treatment);

export const CreateTreatmentBody = Type.Object({
  name: Type.String({ minLength: 1 }),
  description: Type.Optional(Nullable(Type.String())),
  durationMinutes: Type.Optional(Type.Integer({ minimum: 1 })),
  price: Type.Union([Type.Number({ minimum: 0 }), Type.String()]),
});

export const UpdateTreatmentBody = Type.Partial(
  Type.Object({
    name: Type.String({ minLength: 1 }),
    description: Nullable(Type.String()),
    durationMinutes: Type.Integer({ minimum: 1 }),
    price: Type.Union([Type.Number({ minimum: 0 }), Type.String()]),
    active: Type.Boolean(),
  }),
);
