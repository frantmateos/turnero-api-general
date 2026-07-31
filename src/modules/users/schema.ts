import { Type } from '@sinclair/typebox';
import { DataResponse } from '../../lib/schemas.js';

// `owner` no es asignable: es el que creó el consultorio (contacto de
// facturación) y se define en el alta, no acá.
export const InvitableRole = Type.Union([Type.Literal('admin'), Type.Literal('staff')]);

export const TenantUser = Type.Object({
  id: Type.String({ format: 'uuid' }),
  email: Type.String(),
  firstName: Type.String(),
  lastName: Type.String(),
  role: Type.String(),
  // pending = invitado que todavía no aceptó | active | disabled
  status: Type.Union([
    Type.Literal('pending'),
    Type.Literal('active'),
    Type.Literal('disabled'),
  ]),
  createdAt: Type.String({ format: 'date-time' }),
});

export const UserListResponse = DataResponse(Type.Array(TenantUser));
export const UserResponse = DataResponse(TenantUser);

export const InviteUserBody = Type.Object({
  email: Type.String({ format: 'email' }),
  firstName: Type.String({ minLength: 1, maxLength: 80 }),
  lastName: Type.String({ minLength: 1, maxLength: 80 }),
  role: InvitableRole,
});

export const UpdateUserBody = Type.Object({
  role: Type.Optional(InvitableRole),
  active: Type.Optional(Type.Boolean()),
});

export const UserIdParam = Type.Object({ id: Type.String({ format: 'uuid' }) });
