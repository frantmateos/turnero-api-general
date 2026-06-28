import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Money, Nullable } from '../../lib/schemas.js';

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

export const PackageStatus = Type.Union([
  Type.Literal('active'),
  Type.Literal('completed'),
  Type.Literal('cancelled'),
]);

export const AllowedTreatment = Type.Object({
  id: Type.String({ format: 'uuid' }),
  packageTreatmentId: Type.String({ format: 'uuid' }),
  name: Type.String(),
  price: Money,
  sessionsCount: Type.Integer(),
  sessionsUsed: Type.Integer(),
});

export const TreatmentUsage = Type.Object({
  treatmentId: Type.String({ format: 'uuid' }),
  treatmentName: Type.String(),
  timesUsed: Type.Integer(),
  sessionsCount: Type.Integer(),
});

export const PackagePaymentItem = Type.Object({
  id: Type.String({ format: 'uuid' }),
  amount: Money,
  method: Type.String(),
  date: IsoDateTime,
  notes: Nullable(Type.String()),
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
  amountPending: Money,
  isPaid: Type.Boolean(),
  purchaseDate: Type.String(),
  active: Type.Boolean(),
  status: PackageStatus,
  notes: Nullable(Type.String()),
  allowedTreatments: Type.Array(AllowedTreatment),
  treatmentUsage: Type.Array(TreatmentUsage),
  payments: Type.Array(PackagePaymentItem),
});

export const PackageListResponse = DataResponse(Type.Array(Package));
export const PackageResponse = DataResponse(Package);

export const TreatmentSession = Type.Object({
  treatmentId: Type.String({ format: 'uuid' }),
  sessionsCount: Type.Integer({ minimum: 1 }),
});

export const CreatePackageBody = Type.Object({
  clientId: Type.String({ format: 'uuid' }),
  name: Type.Optional(Type.String()),
  // New: per-treatment session counts
  treatmentSessions: Type.Optional(Type.Array(TreatmentSession, { minItems: 1 })),
  // Legacy: flat treatmentIds (sessionsCount defaults to 1)
  treatmentIds: Type.Optional(Type.Array(Type.String({ format: 'uuid' }), { minItems: 1 })),
  // Optional: when treatmentSessions is provided, derived as the sum of per-treatment
  // counts. Required only for the legacy treatmentIds path.
  totalSessions: Type.Optional(Type.Integer({ minimum: 1 })),
  initialUsedSessions: Type.Optional(Type.Integer({ minimum: 0 })),
  totalPrice: Type.Union([Type.Number({ minimum: 0 }), Type.String()]),
  paymentMode: PaymentMode,
  paymentMethod: Type.Optional(PaymentMethod),
  notes: Type.Optional(Nullable(Type.String())),
});

export const UpdatePackageBody = Type.Object({
  name: Type.Optional(Type.String()),
  treatmentSessions: Type.Optional(Type.Array(TreatmentSession, { minItems: 1 })),
  treatmentIds: Type.Optional(Type.Array(Type.String({ format: 'uuid' }), { minItems: 1 })),
  totalSessions: Type.Optional(Type.Integer({ minimum: 1 })),
  usedSessions: Type.Optional(Type.Integer({ minimum: 0 })),
  totalPrice: Type.Optional(Type.Union([Type.Number({ minimum: 0 }), Type.String()])),
  paymentMode: Type.Optional(PaymentMode),
  notes: Type.Optional(Nullable(Type.String())),
});

export const UpdatePackageResponse = DataResponse(Package);

export const RegisterPaymentBody = Type.Object({
  amount: Type.Union([Type.Number({ minimum: 0.01 }), Type.String()]),
  method: PaymentMethod,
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

export const PackageIdParam = Type.Object({
  id: Type.String({ format: 'uuid' }),
});

export const PaymentIdParam = Type.Object({
  id: Type.String({ format: 'uuid' }),
  paymentId: Type.String({ format: 'uuid' }),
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

export const PendingPackageSummary = Type.Object({
  id: Type.String({ format: 'uuid' }),
  clientId: Type.String({ format: 'uuid' }),
  name: Type.String(),
  totalPrice: Money,
  totalAmountPaid: Money,
  amountPending: Money,
  status: PackageStatus,
  purchaseDate: Type.String(),
  clientFirstName: Nullable(Type.String()),
  clientLastName: Nullable(Type.String()),
  clientPhone: Nullable(Type.String()),
});

export const PendingPackageListResponse = DataResponse(Type.Array(PendingPackageSummary));

export const AvailableForAppointmentQuery = Type.Object({
  clientId: Type.String({ format: 'uuid' }),
  treatmentId: Type.String({ format: 'uuid' }),
});

export const AvailableForAppointmentItem = Type.Object({
  packageId: Type.String({ format: 'uuid' }),
  packageName: Type.String(),
  packageTreatmentId: Type.String({ format: 'uuid' }),
  treatmentName: Type.String(),
  sessionsUsed: Type.Integer(),
  sessionsAllocated: Type.Integer(),
  sessionsRemaining: Type.Integer(),
  isLastSession: Type.Boolean(),
  isAlmostDone: Type.Boolean(),
});

export const AvailableForAppointmentResponse = DataResponse(Type.Array(AvailableForAppointmentItem));

export const LinkPackageBody = Type.Object({
  packageId: Type.String({ format: 'uuid' }),
  packageTreatmentId: Type.String({ format: 'uuid' }),
});

export const LinkPackageResponse = DataResponse(
  Type.Object({
    alerts: Type.Array(Type.String()),
    packageCompleted: Type.Boolean(),
  }),
);

export const AppointmentIdParam = Type.Object({
  id: Type.String({ format: 'uuid' }),
});

export const AvailablePackagesResponse = DataResponse(Type.Array(AvailablePackage));

export const ChangePackageBody = Type.Object({
  newPackageId: Type.String({ format: 'uuid' }),
});

const PackageSummary = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  usedSessions: Type.Integer(),
  status: PackageStatus,
});

export const ChangePackageResponse = DataResponse(
  Type.Object({
    oldPackage: PackageSummary,
    newPackage: PackageSummary,
    paymentsMoved: Type.Integer(),
  }),
);
