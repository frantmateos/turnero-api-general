import type { FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { AppError } from '../../lib/errors.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import { MAX_IMAGE_BYTES } from '../../lib/storage.js';
import {
  CreateProductBody,
  ProductImageUploadResponse,
  ProductListResponse,
  ProductResponse,
  UpdateProductBody,
} from './schema.js';
import * as service from './service.js';

function requireTenant(req: { tenant: unknown }) {
  if (!req.tenant) {
    throw new AppError(500, 'TENANT_MISSING', 'El contexto de tenant no fue resuelto');
  }
  return req.tenant as import('../../db/global/schema.js').Tenant;
}

export async function productsRoutes(app: FastifyInstance): Promise<void> {
  // Subida de imagen de vitrina: un archivo, tope 2 MB.
  await app.register(fastifyMultipart, {
    limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0 },
  });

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

  r.post(
    '/products/:id/image',
    {
      preHandler: tenantGuard,
      schema: {
        consumes: ['multipart/form-data'],
        params: IdParam,
        response: {
          200: ProductImageUploadResponse,
          400: ErrorResponse,
          404: ErrorResponse,
          413: ErrorResponse,
          503: ErrorResponse,
        },
      },
    },
    async (req) => {
      const file = await req.file();
      if (!file) throw new AppError(400, 'NO_FILE', 'No se recibió ningún archivo');
      let buffer: Buffer;
      try {
        buffer = await file.toBuffer();
      } catch {
        throw new AppError(413, 'IMAGE_TOO_LARGE', 'La imagen supera el máximo de 2 MB');
      }
      const result = await service.uploadProductImage(
        requireTenantDb(req),
        requireTenant(req).id,
        req.params.id,
        buffer,
        file.mimetype,
      );
      return { data: result };
    },
  );
}
