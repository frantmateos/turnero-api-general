import type { FastifyInstance } from 'fastify';
import { Type } from '@sinclair/typebox';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb, resolveLocalDate } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  AppointmentListResponse,
  AppointmentResponse,
  CreateAppointmentBody,
  ListAppointmentsQuery,
  PaymentIdParam,
  PendingPaymentsResponse,
  RecordPaymentBody,
  UpdateAppointmentBody,
  UpdateAttendanceBody,
} from './schema.js';
import * as service from './service.js';

export async function appointmentsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/appointments',
    {
      preHandler: tenantGuard,
      schema: { querystring: ListAppointmentsQuery, response: { 200: AppointmentListResponse } },
    },
    async (req) => ({ data: await service.list(requireTenantDb(req), req.query) }),
  );

  // Must be before /:id so Fastify does not interpret 'pending-payments' as an id.
  r.get(
    '/appointments/pending-payments',
    {
      preHandler: tenantGuard,
      schema: {
        querystring: Type.Object({ clientId: Type.Optional(Type.String({ format: 'uuid' })) }),
        response: { 200: PendingPaymentsResponse },
      },
    },
    async (req) => ({
      data: await service.pendingPayments(requireTenantDb(req), req.query.clientId),
    }),
  );

  r.get(
    '/appointments/:id',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: AppointmentResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.getById(requireTenantDb(req), req.params.id) }),
  );

  r.post(
    '/appointments',
    {
      preHandler: tenantGuard,
      schema: {
        body: CreateAppointmentBody,
        response: { 200: AppointmentResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.create(requireTenantDb(req), req.body) }),
  );

  r.patch(
    '/appointments/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdateAppointmentBody,
        response: { 200: AppointmentResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) =>
      ({ data: await service.update(requireTenantDb(req), req.params.id, req.body) }),
  );

  r.patch(
    '/appointments/:id/attendance',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdateAttendanceBody,
        response: { 200: AppointmentResponse, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.updateAttendance(
        requireTenantDb(req),
        req.params.id,
        req.body.attendance,
      ),
    }),
  );

  r.patch(
    '/appointments/:id/payment',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: RecordPaymentBody,
        response: {
          200: AppointmentResponse,
          400: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.recordPayment(
        requireTenantDb(req),
        req.params.id,
        { ...req.body, localDate: await resolveLocalDate(req, req.body.localDate) },
        req.log,
      ),
    }),
  );

  r.delete(
    '/appointments/:id/payments/:paymentId',
    {
      preHandler: tenantGuard,
      schema: {
        params: PaymentIdParam,
        response: {
          204: Type.Null(),
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req, reply) => {
      await service.deletePayment(
        requireTenantDb(req),
        req.params.id,
        req.params.paymentId,
        req.user.role,
        await resolveLocalDate(req, undefined),
        req.log,
      );
      return reply.status(204).send(null);
    },
  );

  r.delete(
    '/appointments/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        // `deposit` decide qué hacer con una seña ya cobrada: reembolsarla
        // (devuelve en MP + elimina) o retenerla (soft-cancel). Si el turno tiene
        // seña y no se manda, el service responde 409 DEPOSIT_DECISION_REQUIRED.
        querystring: Type.Object({
          deposit: Type.Optional(
            Type.Union([Type.Literal('refund'), Type.Literal('retain')]),
          ),
        }),
        response: { 204: Type.Null(), 404: ErrorResponse, 409: ErrorResponse, 502: ErrorResponse },
      },
    },
    async (req, reply) => {
      await service.deleteAppointment(
        req.tenant!.id,
        requireTenantDb(req),
        req.params.id,
        { depositAction: req.query.deposit },
        req.log,
      );
      return reply.status(204).send(null);
    },
  );
}
