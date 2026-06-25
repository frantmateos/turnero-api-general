import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Money, Nullable } from '../../lib/schemas.js';
import { Package } from '../packages/schema.js';

export const Client = Type.Object({
  id: Type.String({ format: 'uuid' }),
  firstName: Type.String(),
  lastName: Type.String(),
  phone: Nullable(Type.String()),
  email: Nullable(Type.String()),
  birthDate: Nullable(Type.String()),
  notes: Nullable(Type.String()),
  createdAt: IsoDateTime,
});

export const ClientListResponse = DataResponse(Type.Array(Client));
export const ClientResponse = DataResponse(Client);

export const ListClientsQuery = Type.Object({
  q: Type.Optional(Type.String()),
});

export const CreateClientBody = Type.Object({
  firstName: Type.String({ minLength: 1 }),
  lastName: Type.String({ minLength: 1 }),
  phone: Type.Optional(Nullable(Type.String())),
  email: Type.Optional(Nullable(Type.String({ format: 'email' }))),
  birthDate: Type.Optional(Nullable(Type.String({ format: 'date' }))),
  notes: Type.Optional(Nullable(Type.String())),
});

export const UpdateClientBody = Type.Partial(CreateClientBody);

const AppointmentSummary = Type.Object({
  id: Type.String({ format: 'uuid' }),
  datetime: IsoDateTime,
  attendance: Type.String(),
  paymentStatus: Type.String(),
  amountPaid: Money,
  treatmentName: Nullable(Type.String()),
  employeeName: Nullable(Type.String()),
  price: Nullable(Money),
});

const SaleSummary = Type.Object({
  id: Type.String({ format: 'uuid' }),
  date: IsoDateTime,
  productName: Nullable(Type.String()),
  quantity: Type.Integer(),
  unitPrice: Money,
});

export const ClientProfileResponse = DataResponse(
  Type.Object({
    client: Client,
    activePackages: Type.Array(Package),
    historicPackages: Type.Array(Package),
    recentAppointments: Type.Array(AppointmentSummary),
    recentSales: Type.Array(SaleSummary),
  }),
);
