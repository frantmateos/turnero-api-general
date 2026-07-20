import type { FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { Type } from '@sinclair/typebox';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { AppError } from '../../lib/errors.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import { MAX_IMAGE_BYTES } from '../../lib/storage.js';
import {
  CreateTestimonialBody,
  ImageUploadResponse,
  ReorderBody,
  TestimonialListResponse,
  TestimonialResponse,
  UpdateTestimonialBody,
} from './schema.js';
import * as service from './service.js';

function requireTenant(req: { tenant: unknown }) {
  if (!req.tenant) throw new AppError(500, 'TENANT_MISSING', 'El contexto de tenant no fue resuelto');
  return req.tenant as import('../../db/global/schema.js').Tenant;
}

export async function testimonialsRoutes(app: FastifyInstance): Promise<void> {
  await app.register(fastifyMultipart, {
    limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0 },
  });

  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/testimonials',
    { preHandler: tenantGuard, schema: { response: { 200: TestimonialListResponse } } },
    async (req) => ({ data: await service.list(requireTenantDb(req)) }),
  );

  r.post(
    '/testimonials',
    {
      preHandler: tenantGuard,
      schema: { body: CreateTestimonialBody, response: { 200: TestimonialResponse } },
    },
    async (req) => ({ data: await service.create(requireTenantDb(req), req.body) }),
  );

  r.patch(
    '/testimonials/reorder',
    { preHandler: tenantGuard, schema: { body: ReorderBody, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await service.reorder(requireTenantDb(req), req.body.ids);
      return reply.status(204).send(null);
    },
  );

  r.patch(
    '/testimonials/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdateTestimonialBody,
        response: { 200: TestimonialResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.update(requireTenantDb(req), req.params.id, req.body) }),
  );

  r.delete(
    '/testimonials/:id',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: TestimonialResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.remove(requireTenantDb(req), req.params.id) }),
  );

  r.post(
    '/testimonials/:id/photo',
    {
      preHandler: tenantGuard,
      schema: {
        consumes: ['multipart/form-data'],
        params: IdParam,
        response: {
          200: ImageUploadResponse,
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
      const result = await service.uploadPhoto(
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
