import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import { requireTenantDb, resolveLocalDate } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { Errors } from '../../lib/errors.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  AppointmentIdParam,
  AvailableForAppointmentQuery,
  AvailableForAppointmentResponse,
  AvailablePackagesQuery,
  AvailablePackagesResponse,
  ChangePackageBody,
  ChangePackageResponse,
  ClientPackagesParam,
  CreatePackageBody,
  LinkPackageBody,
  LinkPackageResponse,
  PackageListResponse,
  PackageIdParam,
  PackageResponse,
  PaymentIdParam,
  PendingPackageListResponse,
  RegisterPaymentBody,
  UpdatePackageBody,
  UpdatePackageResponse,
  UsePackageResponse,
} from './schema.js';
import * as service from './service.js';

export async function packagesRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/clients/:id/packages',
    {
      preHandler: tenantGuard,
      schema: { params: ClientPackagesParam, response: { 200: PackageListResponse } },
    },
    async (req) => ({ data: await service.listByClient(requireTenantDb(req), req.params.id) }),
  );

  r.get(
    '/clients/:id/available-packages',
    {
      preHandler: tenantGuard,
      schema: {
        params: ClientPackagesParam,
        querystring: AvailablePackagesQuery,
        response: { 200: AvailablePackagesResponse },
      },
    },
    async (req) => ({
      data: await service.listAvailable(
        requireTenantDb(req),
        req.params.id,
        req.query.treatmentId,
      ),
    }),
  );

  r.get(
    '/packages/pending-balance',
    {
      preHandler: tenantGuard,
      schema: { response: { 200: PendingPackageListResponse } },
    },
    async (req) => ({ data: await service.listPendingBalance(requireTenantDb(req)) }),
  );

  r.get(
    '/packages/available-for-appointment',
    {
      preHandler: tenantGuard,
      schema: {
        querystring: AvailableForAppointmentQuery,
        response: { 200: AvailableForAppointmentResponse },
      },
    },
    async (req) => ({
      data: await service.getAvailableForAppointment(
        requireTenantDb(req),
        req.query.clientId,
        req.query.treatmentId,
      ),
    }),
  );

  r.patch(
    '/appointments/:id/link-package',
    {
      preHandler: tenantGuard,
      schema: {
        params: AppointmentIdParam,
        body: LinkPackageBody,
        response: { 200: LinkPackageResponse, 400: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.linkAppointmentToPackage(
        requireTenantDb(req),
        req.params.id,
        req.body.packageId,
        req.body.packageTreatmentId,
      ),
    }),
  );

  r.delete(
    '/appointments/:id/link-package',
    {
      preHandler: tenantGuard,
      schema: {
        params: AppointmentIdParam,
        response: { 200: Type.Object({ ok: Type.Boolean() }), 404: ErrorResponse },
      },
    },
    async (req) => {
      await service.unlinkAppointmentFromPackage(requireTenantDb(req), req.params.id);
      return { ok: true };
    },
  );

  r.patch(
    '/appointments/:id/change-package',
    {
      preHandler: tenantGuard,
      schema: {
        params: AppointmentIdParam,
        body: ChangePackageBody,
        response: {
          200: ChangePackageResponse,
          400: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.changeAppointmentPackage(
        requireTenantDb(req),
        req.params.id,
        req.body.newPackageId,
      ),
    }),
  );

  r.get(
    '/packages/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: PackageIdParam,
        response: { 200: PackageResponse, 404: ErrorResponse },
      },
    },
    async (req) => {
      const pkg = await service.getOne(requireTenantDb(req), req.params.id);
      if (!pkg) throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
      return { data: pkg };
    },
  );

  r.post(
    '/packages',
    {
      preHandler: tenantGuard,
      schema: { body: CreatePackageBody, response: { 200: PackageResponse, 404: ErrorResponse } },
    },
    async (req) => ({
      data: await service.create(requireTenantDb(req), req.body, req.log, req.user?.userId),
    }),
  );

  r.patch(
    '/packages/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdatePackageBody,
        response: { 200: UpdatePackageResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.update(requireTenantDb(req), req.params.id, req.body),
    }),
  );

  r.delete(
    '/packages/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        response: { 200: Type.Object({ ok: Type.Boolean() }), 404: ErrorResponse },
      },
    },
    async (req) => {
      await service.remove(requireTenantDb(req), req.params.id);
      return { ok: true };
    },
  );

  r.patch(
    '/packages/:id/cancel',
    {
      preHandler: tenantGuard,
      schema: {
        params: PackageIdParam,
        response: { 200: PackageResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.cancelPackage(requireTenantDb(req), req.params.id, req.log),
    }),
  );

  r.post(
    '/packages/:id/payments',
    {
      preHandler: tenantGuard,
      schema: {
        params: PackageIdParam,
        body: RegisterPaymentBody,
        response: { 200: PackageResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.registerPayment(
        requireTenantDb(req),
        req.params.id,
        req.body,
        await resolveLocalDate(req, undefined),
        req.log,
        req.user?.userId,
      ),
    }),
  );

  // Payment-id-only variant used by the caja movements feed (resolves the package
  // from the payment). Registered before the parameterized package route.
  r.delete(
    '/packages/payments/:paymentId',
    {
      preHandler: tenantGuard,
      schema: {
        params: Type.Object({ paymentId: Type.String({ format: 'uuid' }) }),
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
        req.params.paymentId,
        req.user.role,
        await resolveLocalDate(req, undefined),
        req.log,
      );
      return reply.status(204).send(null);
    },
  );

  r.delete(
    '/packages/:id/payments/:paymentId',
    {
      preHandler: tenantGuard,
      schema: {
        params: PaymentIdParam,
        response: {
          200: PackageResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.deletePayment(
        requireTenantDb(req),
        req.params.paymentId,
        req.user.role,
        await resolveLocalDate(req, undefined),
        req.log,
        req.params.id,
      ),
    }),
  );

  r.post(
    '/packages/:id/use',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: Type.Object({ treatmentId: Type.String({ format: 'uuid' }) }),
        response: { 200: UsePackageResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.useWithDetails(requireTenantDb(req), req.params.id, req.body.treatmentId),
    }),
  );
}
