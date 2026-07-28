import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { AppError } from '../../lib/errors.js';
import { sensitiveGuard, tenantGuard } from '../../lib/guards.js';
import { ErrorResponse } from '../../lib/schemas.js';
import {
  isSectionProtected,
  matchesSectionPassword,
  signUnlockToken,
  UNLOCK_TTL,
} from '../../lib/section-lock.js';
import {
  DemandResponse,
  EmployeeRankingResponse,
  FrequentClientsResponse,
  LockStatusResponse,
  PendingCountsResponse,
  RangeQuery,
  RetentionResponse,
  RevenueResponse,
  SummaryResponse,
  TimeseriesResponse,
  TreatmentRankingResponse,
  UnlockBody,
  UnlockResponse,
} from './schema.js';
import * as service from './service.js';

export async function reportsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  // ── Candado por contraseña (ver lib/section-lock.ts) ──────────────────────

  // El front pregunta antes de pintar la sección: si el tenant no tiene
  // contraseña cargada no muestra el candado. No revela nada de la contraseña.
  r.get(
    '/reports/lock-status',
    { preHandler: tenantGuard, schema: { response: { 200: LockStatusResponse } } },
    async (req) => ({ data: { locked: isSectionProtected(req) } }),
  );

  // Cambia la contraseña por un token corto. Rate limit propio y agresivo: la
  // contraseña la elige el consultorio y suele ser corta, así que sin esto un
  // bucle la adivina en minutos.
  r.post(
    '/reports/unlock',
    {
      preHandler: tenantGuard,
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        body: UnlockBody,
        response: { 200: UnlockResponse, 401: ErrorResponse },
      },
    },
    async (req) => {
      const expected = req.tenant?.reportsPassword;
      // Sin contraseña cargada no hay nada que desbloquear: el token igual sirve
      // para que el front no tenga que distinguir el caso.
      if (expected && !matchesSectionPassword(req.body.password, expected)) {
        req.log.warn({ code: 'INVALID_SECTION_PASSWORD' }, 'Contraseña de sección incorrecta');
        throw new AppError(401, 'INVALID_SECTION_PASSWORD', 'Contraseña incorrecta');
      }
      return {
        data: { token: signUnlockToken(req), expiresInMinutes: Number.parseInt(UNLOCK_TTL, 10) },
      };
    },
  );

  r.get(
    '/reports/summary',
    {
      preHandler: sensitiveGuard,
      schema: { querystring: RangeQuery, response: { 200: SummaryResponse } },
    },
    async (req) => ({ data: await service.summary(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/timeseries',
    {
      preHandler: sensitiveGuard,
      schema: { querystring: RangeQuery, response: { 200: TimeseriesResponse } },
    },
    async (req) => ({ data: await service.timeseries(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/demand',
    {
      preHandler: sensitiveGuard,
      schema: { querystring: RangeQuery, response: { 200: DemandResponse } },
    },
    async (req) => ({ data: await service.demand(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/retention',
    {
      preHandler: sensitiveGuard,
      schema: { querystring: RangeQuery, response: { 200: RetentionResponse } },
    },
    async (req) => ({ data: await service.retention(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/revenue',
    {
      preHandler: sensitiveGuard,
      schema: { querystring: RangeQuery, response: { 200: RevenueResponse } },
    },
    async (req) => ({ data: await service.revenue(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/treatments',
    {
      preHandler: sensitiveGuard,
      schema: { querystring: RangeQuery, response: { 200: TreatmentRankingResponse } },
    },
    async (req) => ({ data: await service.treatmentRanking(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/employees',
    {
      preHandler: sensitiveGuard,
      schema: { querystring: RangeQuery, response: { 200: EmployeeRankingResponse } },
    },
    async (req) => ({ data: await service.employeeRanking(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/reports/frequent-clients',
    {
      preHandler: sensitiveGuard,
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
