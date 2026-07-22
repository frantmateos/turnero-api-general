import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import {
  DemandResponse,
  EmployeeRankingResponse,
  FrequentClientsResponse,
  PendingCountsResponse,
  RangeQuery,
  RetentionResponse,
  RevenueResponse,
  SummaryResponse,
  TimeseriesResponse,
  TreatmentRankingResponse,
} from './schema.js';
import * as service from './service.js';

export async function reportsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/reports/summary',
    {
      preHandler: tenantGuard,
      schema: { querystring: RangeQuery, response: { 200: SummaryResponse } },
    },
    async (req) => ({ data: await service.summary(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/timeseries',
    {
      preHandler: tenantGuard,
      schema: { querystring: RangeQuery, response: { 200: TimeseriesResponse } },
    },
    async (req) => ({ data: await service.timeseries(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/demand',
    {
      preHandler: tenantGuard,
      schema: { querystring: RangeQuery, response: { 200: DemandResponse } },
    },
    async (req) => ({ data: await service.demand(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/retention',
    {
      preHandler: tenantGuard,
      schema: { querystring: RangeQuery, response: { 200: RetentionResponse } },
    },
    async (req) => ({ data: await service.retention(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/revenue',
    {
      preHandler: tenantGuard,
      schema: { querystring: RangeQuery, response: { 200: RevenueResponse } },
    },
    async (req) => ({ data: await service.revenue(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/treatments',
    {
      preHandler: tenantGuard,
      schema: { querystring: RangeQuery, response: { 200: TreatmentRankingResponse } },
    },
    async (req) => ({ data: await service.treatmentRanking(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/employees',
    {
      preHandler: tenantGuard,
      schema: { querystring: RangeQuery, response: { 200: EmployeeRankingResponse } },
    },
    async (req) => ({ data: await service.employeeRanking(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/frequent-clients',
    {
      preHandler: tenantGuard,
      schema: { querystring: RangeQuery, response: { 200: FrequentClientsResponse } },
    },
    async (req) => ({ data: await service.frequentClients(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/pending-counts',
    {
      preHandler: tenantGuard,
      schema: { response: { 200: PendingCountsResponse } },
    },
    async (req) => ({ data: await service.pendingCounts(requireTenantDb(req)) }),
  );
}
