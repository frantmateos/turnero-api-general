import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  CreateTreatmentBody,
  TreatmentListResponse,
  TreatmentResponse,
  UpdateTreatmentBody,
} from './schema.js';
import * as service from './service.js';

export async function treatmentsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/treatments',
    { preHandler: tenantGuard, schema: { response: { 200: TreatmentListResponse } } },
    async (req) => ({ data: await service.list(requireTenantDb(req)) }),
  );

  r.post(
    '/treatments',
    {
      preHandler: tenantGuard,
      schema: { body: CreateTreatmentBody, response: { 200: TreatmentResponse } },
    },
    async (req) => ({ data: await service.create(requireTenantDb(req), req.body) }),
  );

  r.patch(
    '/treatments/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdateTreatmentBody,
        response: { 200: TreatmentResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.update(requireTenantDb(req), req.params.id, req.body) }),
  );

  r.delete(
    '/treatments/:id',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: TreatmentResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.remove(requireTenantDb(req), req.params.id) }),
  );
}
