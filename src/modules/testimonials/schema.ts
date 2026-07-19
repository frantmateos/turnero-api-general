import { Type } from '@sinclair/typebox';
import { DataResponse, Nullable } from '../../lib/schemas.js';

// Testimonio / reseña cargada a mano por el tenant.
export const Testimonial = Type.Object({
  id: Type.String({ format: 'uuid' }),
  authorName: Type.String(),
  text: Type.String(),
  photoUrl: Nullable(Type.String()),
  rating: Nullable(Type.Integer()),
  active: Type.Boolean(),
  sortOrder: Type.Integer(),
});

export const TestimonialListResponse = DataResponse(Type.Array(Testimonial));
export const TestimonialResponse = DataResponse(Testimonial);

export const CreateTestimonialBody = Type.Object({
  authorName: Type.String({ minLength: 1, maxLength: 120 }),
  text: Type.String({ minLength: 1, maxLength: 800 }),
  rating: Type.Optional(Nullable(Type.Integer({ minimum: 1, maximum: 5 }))),
  sortOrder: Type.Optional(Type.Integer({ minimum: 0 })),
});

export const UpdateTestimonialBody = Type.Partial(
  Type.Object({
    authorName: Type.String({ minLength: 1, maxLength: 120 }),
    text: Type.String({ minLength: 1, maxLength: 800 }),
    rating: Nullable(Type.Integer({ minimum: 1, maximum: 5 })),
    active: Type.Boolean(),
    sortOrder: Type.Integer({ minimum: 0 }),
  }),
);

export const ReorderBody = Type.Object({ ids: Type.Array(Type.String({ format: 'uuid' })) });
export const ImageUploadResponse = DataResponse(Type.Object({ url: Type.String() }));
