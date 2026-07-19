import type { FastifyInstance } from 'fastify';
import { Type } from '@sinclair/typebox';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  CreateEmployeeBody,
  CreateTimeOffBody,
  EligibleTreatmentsResponse,
  EmployeeListResponse,
  EmployeeResponse,
  PutScheduleBody,
  PutTreatmentsBody,
  ScheduleResponse,
  TimeOffListResponse,
  TimeOffResponse,
  UpdateEmployeeBody,
} from './schema.js';
import * as service from './service.js';

export async function employeesRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/employees',
    { preHandler: tenantGuard, schema: { response: { 200: EmployeeListResponse } } },
    async (req) => ({ data: await service.list(requireTenantDb(req)) }),
  );

  r.post(
    '/employees',
    {
      preHandler: tenantGuard,
      schema: { body: CreateEmployeeBody, response: { 200: EmployeeResponse } },
    },
    async (req) => ({ data: await service.create(requireTenantDb(req), req.body) }),
  );

  r.patch(
    '/employees/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdateEmployeeBody,
        response: { 200: EmployeeResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.update(requireTenantDb(req), req.params.id, req.body) }),
  );

  r.delete(
    '/employees/:id',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: EmployeeResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.remove(requireTenantDb(req), req.params.id) }),
  );

  // ── Scheduling por profesional (modo professional de auto-reserva) ──────────

  r.get(
    '/employees/:id/schedule',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: ScheduleResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.getSchedule(requireTenantDb(req), req.params.id) }),
  );

  r.put(
    '/employees/:id/schedule',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: PutScheduleBody,
        response: { 200: ScheduleResponse, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.putSchedule(requireTenantDb(req), req.params.id, req.body.entries),
    }),
  );

  r.get(
    '/employees/:id/treatments',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: EligibleTreatmentsResponse, 404: ErrorResponse } },
    },
    async (req) => ({
      data: await service.getEligibleTreatments(requireTenantDb(req), req.params.id),
    }),
  );

  r.put(
    '/employees/:id/treatments',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: PutTreatmentsBody,
        response: { 200: EligibleTreatmentsResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.putTreatments(requireTenantDb(req), req.params.id, req.body.treatmentIds),
    }),
  );

  r.get(
    '/employees/:id/time-off',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: TimeOffListResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.listTimeOff(requireTenantDb(req), req.params.id) }),
  );

  r.post(
    '/employees/:id/time-off',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: CreateTimeOffBody,
        response: { 200: TimeOffResponse, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.createTimeOff(requireTenantDb(req), req.params.id, {
        startDate: req.body.startDate,
        endDate: req.body.endDate,
        reason: req.body.reason ?? null,
      }),
    }),
  );

  r.delete(
    '/employees/:id/time-off/:offId',
    {
      preHandler: tenantGuard,
      schema: {
        params: Type.Object({
          id: Type.String({ format: 'uuid' }),
          offId: Type.String({ format: 'uuid' }),
        }),
        response: { 204: Type.Null(), 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      await service.deleteTimeOff(requireTenantDb(req), req.params.id, req.params.offId);
      return reply.status(204).send(null);
    },
  );
}
