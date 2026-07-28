import { Type } from '@sinclair/typebox';
import { DataResponse, Money } from '../../lib/schemas.js';

export const RangeQuery = Type.Object({
  from: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  to: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
});

export const RevenueResponse = DataResponse(
  Type.Array(
    Type.Object({
      date: Type.String(),
      totalAppointments: Money,
      totalSales: Money,
      totalGeneral: Money,
    }),
  ),
);

export const TreatmentRankingResponse = DataResponse(
  Type.Array(
    Type.Object({
      treatmentId: Type.String({ format: 'uuid' }),
      name: Type.String(),
      count: Type.Integer(),
      totalAmount: Money,
    }),
  ),
);

export const EmployeeRankingResponse = DataResponse(
  Type.Array(
    Type.Object({
      employeeId: Type.String({ format: 'uuid' }),
      firstName: Type.String(),
      lastName: Type.String(),
      count: Type.Integer(),
      noShows: Type.Integer(),
      totalAmount: Money,
    }),
  ),
);

const PeriodKpis = Type.Object({
  revenue: Money,
  appointmentRevenue: Money,
  salesRevenue: Money,
  attended: Type.Integer(),
  noShows: Type.Integer(),
  scheduled: Type.Integer(),
  cancelled: Type.Integer(),
  avgTicket: Money,
  noShowRate: Type.Number(),
  cancellationRate: Type.Number(),
  uniqueClients: Type.Integer(),
  newClients: Type.Integer(),
});

export const SummaryResponse = DataResponse(
  Type.Object({
    range: Type.Object({ from: Type.String(), to: Type.String() }),
    current: PeriodKpis,
    previous: PeriodKpis,
    collection: Type.Object({
      billed: Money,
      collected: Money,
      pending: Money,
      rate: Type.Number(),
    }),
    paymentMethods: Type.Array(Type.Object({ method: Type.String(), total: Money })),
    deposit: Type.Object({
      withDeposit: Type.Integer(),
      withDepositNoShowRate: Type.Number(),
      withoutDeposit: Type.Integer(),
      withoutDepositNoShowRate: Type.Number(),
    }),
  }),
);

export const TimeseriesResponse = DataResponse(
  Type.Array(
    Type.Object({
      date: Type.String(),
      revenueAppointments: Money,
      revenueSales: Money,
      revenueTotal: Money,
      scheduled: Type.Integer(),
      present: Type.Integer(),
      absent: Type.Integer(),
      cancelled: Type.Integer(),
    }),
  ),
);

export const DemandResponse = DataResponse(
  Type.Array(
    Type.Object({
      dow: Type.Integer({ minimum: 0, maximum: 6 }),
      hour: Type.Integer({ minimum: 0, maximum: 23 }),
      count: Type.Integer(),
    }),
  ),
);

export const RetentionResponse = DataResponse(
  Type.Object({
    newVsReturning: Type.Array(
      Type.Object({
        month: Type.String(),
        newClients: Type.Integer(),
        returningClients: Type.Integer(),
      }),
    ),
    rebooking: Type.Object({
      attended: Type.Integer(),
      rebooked: Type.Integer(),
      rate: Type.Number(),
    }),
    atRisk: Type.Array(
      Type.Object({
        clientId: Type.String({ format: 'uuid' }),
        firstName: Type.String(),
        lastName: Type.String(),
        lastVisit: Type.String(),
        visits: Type.Integer(),
      }),
    ),
  }),
);

export const FrequentClientsResponse = DataResponse(
  Type.Array(
    Type.Object({
      clientId: Type.String({ format: 'uuid' }),
      firstName: Type.String(),
      lastName: Type.String(),
      visits: Type.Integer(),
    }),
  ),
);

export const PendingCountsResponse = DataResponse(
  Type.Object({
    pendingClients: Type.Integer(),
  }),
);

// ── Candado de secciones sensibles (ver lib/section-lock.ts) ─────────────────

export const UnlockBody = Type.Object({
  password: Type.String({ minLength: 1, maxLength: 200 }),
});

// `locked: false` = el tenant no tiene contraseña cargada; el front no muestra
// el candado. `token` solo viene cuando hubo desbloqueo efectivo.
export const LockStatusResponse = DataResponse(
  Type.Object({
    locked: Type.Boolean(),
  }),
);

export const UnlockResponse = DataResponse(
  Type.Object({
    token: Type.String(),
    expiresInMinutes: Type.Integer(),
  }),
);
