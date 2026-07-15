import type { FastifyInstance } from 'fastify';
import { Type } from '@sinclair/typebox';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { AppError } from '../../lib/errors.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  BookingConfigResponse,
  BookingRequestListResponse,
  BookingRequestStatusQuery,
  ClinicHoursResponse,
  ClosedDateListResponse,
  ClosedDateResponse,
  CreateClosedDateBody,
  PutClinicHoursBody,
  PutTreatmentOperatorsBody,
  PutTreatmentRoomsBody,
  TreatmentOperatorsResponse,
  TreatmentRoomsResponse,
  UpdateBookingConfigBody,
} from './schema.js';
import * as service from './service.js';

function requireTenant(req: { tenant: unknown }) {
  if (!req.tenant) {
    throw new AppError(500, 'TENANT_MISSING', 'El contexto de tenant no fue resuelto');
  }
  return req.tenant as import('../../db/global/schema.js').Tenant;
}

export async function bookingRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/booking/config',
    { preHandler: tenantGuard, schema: { response: { 200: BookingConfigResponse } } },
    async (req) => ({ data: await service.getConfig(requireTenantDb(req), requireTenant(req)) }),
  );

  r.patch(
    '/booking/config',
    {
      preHandler: tenantGuard,
      schema: {
        body: UpdateBookingConfigBody,
        response: { 200: BookingConfigResponse, 400: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.updateConfig(requireTenantDb(req), requireTenant(req), req.body),
    }),
  );

  r.get(
    '/booking/requests',
    {
      preHandler: tenantGuard,
      schema: {
        querystring: BookingRequestStatusQuery,
        response: { 200: BookingRequestListResponse },
      },
    },
    async (req) => ({
      data: await service.listRequests(requireTenantDb(req), req.query.status ?? 'pending'),
    }),
  );

  r.post(
    '/booking/requests/:id/approve',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 204: Type.Null(), 404: ErrorResponse } },
    },
    async (req, reply) => {
      await service.approveRequest(requireTenantDb(req), req.params.id);
      return reply.status(204).send(null);
    },
  );

  r.post(
    '/booking/requests/:id/reject',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 204: Type.Null(), 404: ErrorResponse } },
    },
    async (req, reply) => {
      await service.rejectRequest(requireTenantDb(req), req.params.id);
      return reply.status(204).send(null);
    },
  );

  r.get(
    '/booking/closed-dates',
    { preHandler: tenantGuard, schema: { response: { 200: ClosedDateListResponse } } },
    async (req) => ({ data: await service.listClosedDates(requireTenantDb(req)) }),
  );

  r.post(
    '/booking/closed-dates',
    {
      preHandler: tenantGuard,
      schema: { body: CreateClosedDateBody, response: { 200: ClosedDateResponse } },
    },
    async (req) => ({ data: await service.createClosedDate(requireTenantDb(req), req.body) }),
  );

  r.delete(
    '/booking/closed-dates/:id',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 204: Type.Null(), 404: ErrorResponse } },
    },
    async (req, reply) => {
      await service.deleteClosedDate(requireTenantDb(req), req.params.id);
      return reply.status(204).send(null);
    },
  );

  // ── Horario semanal ─────────────────────────────────────────────────────────

  r.get(
    '/booking/hours',
    { preHandler: tenantGuard, schema: { response: { 200: ClinicHoursResponse } } },
    async (req) => ({ data: await service.getClinicHours(requireTenantDb(req)) }),
  );

  r.put(
    '/booking/hours',
    {
      preHandler: tenantGuard,
      schema: { body: PutClinicHoursBody, response: { 200: ClinicHoursResponse, 400: ErrorResponse } },
    },
    async (req) => ({ data: await service.putClinicHours(requireTenantDb(req), req.body.entries) }),
  );

  // ── Camillas / operadores por servicio ──────────────────────────────────────

  r.get(
    '/booking/treatments/:id/rooms',
    { preHandler: tenantGuard, schema: { params: IdParam, response: { 200: TreatmentRoomsResponse } } },
    async (req) => ({ data: await service.getTreatmentRooms(requireTenantDb(req), req.params.id) }),
  );

  r.put(
    '/booking/treatments/:id/rooms',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, body: PutTreatmentRoomsBody, response: { 200: TreatmentRoomsResponse } },
    },
    async (req) => ({
      data: await service.putTreatmentRooms(requireTenantDb(req), req.params.id, req.body.rooms),
    }),
  );

  r.get(
    '/booking/treatments/:id/operators',
    { preHandler: tenantGuard, schema: { params: IdParam, response: { 200: TreatmentOperatorsResponse } } },
    async (req) => ({
      data: await service.getTreatmentOperators(requireTenantDb(req), req.params.id),
    }),
  );

  r.put(
    '/booking/treatments/:id/operators',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: PutTreatmentOperatorsBody,
        response: { 200: TreatmentOperatorsResponse },
      },
    },
    async (req) => ({
      data: await service.putTreatmentOperators(requireTenantDb(req), req.params.id, req.body.employeeIds),
    }),
  );
}
