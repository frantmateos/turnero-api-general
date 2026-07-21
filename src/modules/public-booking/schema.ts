import { Type } from '@sinclair/typebox';
import { DataResponse, ErrorResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

export const SlugParam = Type.Object({ slug: Type.String({ minLength: 1 }) });

const PublicTreatment = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  durationMinutes: Type.Integer(),
  price: Type.String(),
  // Monto de seña a pagar al reservar (pay-to-book). null = sin seña.
  depositAmount: Nullable(Type.String()),
});

export const ClinicResponse = DataResponse(
  Type.Object({
    clinicName: Type.String(),
    operatorRequired: Type.Boolean(),
    showPrices: Type.Boolean(),
    // true si la reserva online exige pagar seña (MP vinculado + pay-to-book on).
    depositRequired: Type.Boolean(),
    address: Type.String(),
    welcomeText: Type.String(),
    instagram: Type.String(),
    contactPhone: Type.String(),
    logoUrl: Type.String(),
    coverUrl: Type.String(),
    primaryColor: Type.String(),
    secondaryColor: Type.String(),
    fontPair: Type.Union([
      Type.Literal('classic'),
      Type.Literal('editorial'),
      Type.Literal('modern'),
      Type.Literal('warm'),
    ]),
    layoutPreset: Type.Union([
      Type.Literal('clinico'),
      Type.Literal('editorial'),
      Type.Literal('bold'),
    ]),
    tagline: Type.String(),
    aboutText: Type.String(),
    faq: Type.Array(Type.Object({ q: Type.String(), a: Type.String() })),
    theme: Type.Union([Type.Literal('light'), Type.Literal('dark')]),
    hours: Type.Array(
      Type.Object({
        weekday: Type.Integer(),
        startTime: Type.String(),
        endTime: Type.String(),
      }),
    ),
    treatments: Type.Array(PublicTreatment),
  }),
);

const PublicProduct = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  description: Nullable(Type.String()),
  price: Nullable(Type.String()),
  imageUrl: Nullable(Type.String()),
});
export const PublicProductsResponse = DataResponse(Type.Array(PublicProduct));

const PublicTeamMember = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  role: Nullable(Type.String()),
  bio: Nullable(Type.String()),
  photoUrl: Nullable(Type.String()),
});
export const PublicTeamResponse = DataResponse(Type.Array(PublicTeamMember));

const PublicGalleryImage = Type.Object({
  id: Type.String({ format: 'uuid' }),
  imageUrl: Type.String(),
  caption: Nullable(Type.String()),
});
export const PublicGalleryResponse = DataResponse(Type.Array(PublicGalleryImage));

const PublicTestimonial = Type.Object({
  id: Type.String({ format: 'uuid' }),
  authorName: Type.String(),
  text: Type.String(),
  photoUrl: Nullable(Type.String()),
  rating: Nullable(Type.Integer()),
});
export const PublicTestimonialsResponse = DataResponse(Type.Array(PublicTestimonial));

export const EmployeesQuery = Type.Object({ treatmentId: Type.String({ format: 'uuid' }) });
export const EmployeesResponse = DataResponse(
  Type.Array(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      firstName: Type.String(),
      lastName: Type.String(),
    }),
  ),
);

export const AvailabilityQuery = Type.Object({
  date: Type.String({ format: 'date' }),
  treatmentId: Type.String({ format: 'uuid' }),
  employeeId: Type.Optional(Type.String({ format: 'uuid' })),
});
export const AvailabilityResponse = DataResponse(
  Type.Object({ slots: Type.Array(Type.String()) }),
);

export const CreateBookingBody = Type.Object({
  date: Type.String({ format: 'date' }),
  time: Type.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }),
  treatmentId: Type.String({ format: 'uuid' }),
  employeeId: Type.Optional(Type.String({ format: 'uuid' })),
  firstName: Type.String({ minLength: 1, maxLength: 80 }),
  lastName: Type.String({ minLength: 1, maxLength: 80 }),
  phone: Type.String({ minLength: 6, maxLength: 30 }),
  email: Type.Optional(Nullable(Type.String({ format: 'email', maxLength: 254 }))),
  countryCode: Type.Optional(Type.String({ maxLength: 4 })),
  consent: Type.Boolean(),
  notes: Type.Optional(Nullable(Type.String({ maxLength: 500 }))),
});
export const CreateBookingResponse = DataResponse(
  Type.Object({
    status: Type.Union([
      Type.Literal('pending'),
      Type.Literal('approved'),
      Type.Literal('payment_pending'),
    ]),
    manageToken: Type.String(),
    // Presente solo en pay-to-book: link de MercadoPago para pagar la seña.
    initPoint: Type.Optional(Type.String()),
  }),
);

export const ManageParam = Type.Object({
  slug: Type.String({ minLength: 1 }),
  token: Type.String({ minLength: 1 }),
});
export const ManageResponse = DataResponse(
  Type.Object({
    datetime: IsoDateTime,
    durationMinutes: Type.Integer(),
    treatmentName: Nullable(Type.String()),
    status: Type.String(),
    canCancel: Type.Boolean(),
    canReschedule: Type.Boolean(),
  }),
);

export const RescheduleBody = Type.Object({
  date: Type.String({ format: 'date' }),
  time: Type.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }),
});

export { ErrorResponse };
