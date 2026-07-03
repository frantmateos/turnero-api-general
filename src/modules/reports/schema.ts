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
      totalAmount: Money,
    }),
  ),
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
