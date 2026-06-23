import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

const Shift = Type.Union([
  Type.Literal('morning'),
  Type.Literal('afternoon'),
  Type.Literal('both'),
]);

export const Employee = Type.Object({
  id: Type.String({ format: 'uuid' }),
  firstName: Type.String(),
  lastName: Type.String(),
  active: Type.Boolean(),
  color: Nullable(Type.String()),
  shift: Nullable(Type.String()),
  createdAt: IsoDateTime,
});

export const EmployeeListResponse = DataResponse(Type.Array(Employee));
export const EmployeeResponse = DataResponse(Employee);

export const CreateEmployeeBody = Type.Object({
  firstName: Type.String({ minLength: 1 }),
  lastName: Type.String({ minLength: 1 }),
  color: Type.Optional(Nullable(Type.String())),
  shift: Type.Optional(Nullable(Shift)),
});

export const UpdateEmployeeBody = Type.Partial(
  Type.Object({
    firstName: Type.String({ minLength: 1 }),
    lastName: Type.String({ minLength: 1 }),
    active: Type.Boolean(),
    color: Nullable(Type.String()),
    shift: Nullable(Shift),
  }),
);
