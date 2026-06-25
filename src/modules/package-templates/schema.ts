import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Money, Nullable } from '../../lib/schemas.js';

export const TemplateTreatmentSession = Type.Object({
  treatmentId: Type.String({ format: 'uuid' }),
  sessionsCount: Type.Integer({ minimum: 1 }),
});

export const TemplateTreatment = Type.Object({
  treatmentId: Type.String({ format: 'uuid' }),
  name: Type.String(),
  price: Money,
  sessionsCount: Type.Integer(),
});

export const PackageTemplate = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  description: Nullable(Type.String()),
  basePrice: Nullable(Money),
  isActive: Type.Boolean(),
  createdAt: IsoDateTime,
  totalSessions: Type.Integer(),
  treatments: Type.Array(TemplateTreatment),
});

export const PackageTemplateListResponse = DataResponse(Type.Array(PackageTemplate));
export const PackageTemplateResponse = DataResponse(PackageTemplate);

export const CreatePackageTemplateBody = Type.Object({
  name: Type.String({ minLength: 1 }),
  description: Type.Optional(Nullable(Type.String())),
  basePrice: Type.Optional(Nullable(Type.Union([Type.Number({ minimum: 0 }), Type.String()]))),
  treatmentSessions: Type.Array(TemplateTreatmentSession, { minItems: 1 }),
});

export const UpdatePackageTemplateBody = Type.Object({
  name: Type.Optional(Type.String({ minLength: 1 })),
  description: Type.Optional(Nullable(Type.String())),
  basePrice: Type.Optional(Nullable(Type.Union([Type.Number({ minimum: 0 }), Type.String()]))),
  isActive: Type.Optional(Type.Boolean()),
  treatmentSessions: Type.Optional(Type.Array(TemplateTreatmentSession, { minItems: 1 })),
});
