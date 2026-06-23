import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  CreateEmployeeBody,
  EmployeeListResponse,
  EmployeeResponse,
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
}
