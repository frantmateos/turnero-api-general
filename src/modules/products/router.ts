import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  CreateProductBody,
  ProductListResponse,
  ProductResponse,
  UpdateProductBody,
} from './schema.js';
import * as service from './service.js';

export async function productsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/products',
    { preHandler: tenantGuard, schema: { response: { 200: ProductListResponse } } },
    async (req) => ({ data: await service.list(requireTenantDb(req)) }),
  );

  r.post(
    '/products',
    {
      preHandler: tenantGuard,
      schema: { body: CreateProductBody, response: { 200: ProductResponse } },
    },
    async (req) => ({ data: await service.create(requireTenantDb(req), req.body) }),
  );

  r.patch(
    '/products/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdateProductBody,
        response: { 200: ProductResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.update(requireTenantDb(req), req.params.id, req.body) }),
  );

  r.delete(
    '/products/:id',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: ProductResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.remove(requireTenantDb(req), req.params.id) }),
  );
}
