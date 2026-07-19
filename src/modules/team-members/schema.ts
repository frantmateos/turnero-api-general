import { Type } from '@sinclair/typebox';
import { DataResponse, Nullable } from '../../lib/schemas.js';

// Miembro del equipo / profesional a cargo (sección pública de la página).
export const TeamMember = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  role: Nullable(Type.String()),
  bio: Nullable(Type.String()),
  photoUrl: Nullable(Type.String()),
  active: Type.Boolean(),
  sortOrder: Type.Integer(),
});

export const TeamMemberListResponse = DataResponse(Type.Array(TeamMember));
export const TeamMemberResponse = DataResponse(TeamMember);

export const CreateTeamMemberBody = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 120 }),
  role: Type.Optional(Nullable(Type.String({ maxLength: 120 }))),
  bio: Type.Optional(Nullable(Type.String({ maxLength: 400 }))),
  sortOrder: Type.Optional(Type.Integer({ minimum: 0 })),
});

export const UpdateTeamMemberBody = Type.Partial(
  Type.Object({
    name: Type.String({ minLength: 1, maxLength: 120 }),
    role: Nullable(Type.String({ maxLength: 120 })),
    bio: Nullable(Type.String({ maxLength: 400 })),
    active: Type.Boolean(),
    sortOrder: Type.Integer({ minimum: 0 }),
  }),
);

export const ReorderBody = Type.Object({ ids: Type.Array(Type.String({ format: 'uuid' })) });
export const ImageUploadResponse = DataResponse(Type.Object({ url: Type.String() }));
