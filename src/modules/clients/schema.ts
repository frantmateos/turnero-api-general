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
  blockedFromBooking: Type.Boolean(),
  noShowCount: Type.Integer(),
  createdAt: IsoDateTime,
});

export const ClientListResponse = DataResponse(
  Type.Object({
    items: Type.Array(Client),
    total: Type.Integer(),
  }),
);
export const ClientResponse = DataResponse(Client);

export const ListClientsQuery = Type.Object({
  q: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
});

// Resumen de clientes inactivos: total de clientes y quiénes no visitan desde
// antes de la fecha de corte. Reemplaza la descarga de toda la historia de
// turnos que el frontend hacía para calcular lo mismo.
export const ClientStatsQuery = Type.Object({
  inactiveSince: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
});

export const ClientStatsResponse = DataResponse(
  Type.Object({
    totalClients: Type.Integer(),
    inactive: Type.Array(
      Type.Object({
        id: Type.String({ format: 'uuid' }),
        firstName: Type.String(),
        lastName: Type.String(),
        phone: Nullable(Type.String()),
        lastVisit: IsoDateTime,
      }),
    ),
  }),
);

export const CreateClientBody = Type.Object({
  firstName: Type.String({ minLength: 1 }),
  lastName: Type.String({ minLength: 1 }),
  phone: Type.Optional(Nullable(Type.String())),
  email: Type.Optional(Nullable(Type.String({ format: 'email' }))),
  birthDate: Type.Optional(Nullable(Type.String({ format: 'date' }))),
  notes: Type.Optional(Nullable(Type.String())),
  blockedFromBooking: Type.Optional(Type.Boolean()),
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
    // Deuda total del cliente (turnos + ventas pendientes), calculada en SQL.
    // Evita que el frontend descargue las listas globales de pendientes.
    pendingBalance: Money,
  }),
);
