import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  AvailablePackagesQuery,
  AvailablePackagesResponse,
  ClientPackagesParam,
  CreatePackageBody,
  PackageListResponse,
  PackageResponse,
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

  r.post(
    '/packages',
    {
      preHandler: tenantGuard,
      schema: { body: CreatePackageBody, response: { 200: PackageResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.create(requireTenantDb(req), req.body) }),
  );

  r.post(
    '/packages/:id/use',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        response: { 200: UsePackageResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.useWithDetails(requireTenantDb(req), req.params.id) }),
  );
}
