import { Type } from '@sinclair/typebox';
import { DataResponse, Money, Nullable } from '../../lib/schemas.js';

export const PaymentMode = Type.Union([
  Type.Literal('full_payment'),
  Type.Literal('per_session'),
]);

export const PaymentMethod = Type.Union([
  Type.Literal('cash'),
  Type.Literal('transfer'),
  Type.Literal('debit'),
  Type.Literal('credit'),
  Type.Literal('mercadopago'),
]);

export const AllowedTreatment = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  price: Money,
});

export const TreatmentUsage = Type.Object({
  treatmentId: Type.String({ format: 'uuid' }),
  treatmentName: Type.String(),
  timesUsed: Type.Integer(),
});

export const Package = Type.Object({
  id: Type.String({ format: 'uuid' }),
  clientId: Type.String({ format: 'uuid' }),
  name: Type.String(),
  totalSessions: Type.Integer(),
  usedSessions: Type.Integer(),
  remainingSessions: Type.Integer(),
  totalPrice: Money,
  paymentMode: PaymentMode,
  totalAmountPaid: Money,
  purchaseDate: Type.String(),
  active: Type.Boolean(),
  notes: Nullable(Type.String()),
  allowedTreatments: Type.Array(AllowedTreatment),
  treatmentUsage: Type.Array(TreatmentUsage),
});

export const PackageListResponse = DataResponse(Type.Array(Package));
export const PackageResponse = DataResponse(Package);

export const CreatePackageBody = Type.Object({
  clientId: Type.String({ format: 'uuid' }),
  name: Type.Optional(Type.String()),
  treatmentIds: Type.Array(Type.String({ format: 'uuid' }), { minItems: 1 }),
  totalSessions: Type.Integer({ minimum: 1 }),
  totalPrice: Type.Union([Type.Number({ minimum: 0 }), Type.String()]),
  paymentMode: PaymentMode,
  paymentMethod: Type.Optional(PaymentMethod),
  notes: Type.Optional(Nullable(Type.String())),
});

export const UsePackageResponse = DataResponse(
  Type.Object({
    package: Package,
    completed: Type.Boolean(),
  }),
);

export const ClientPackagesParam = Type.Object({
  id: Type.String({ format: 'uuid' }),
});

export const AvailablePackagesQuery = Type.Object({
  treatmentId: Type.String({ format: 'uuid' }),
});

export const AvailablePackage = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  remainingSessions: Type.Integer(),
  paymentMode: PaymentMode,
  sessionPrice: Money,
});

export const AvailablePackagesResponse = DataResponse(Type.Array(AvailablePackage));
