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
  GalleryListResponse,
  GalleryResponse,
  ReorderBody,
  UpdateGalleryBody,
} from './schema.js';
import * as service from './service.js';

function requireTenant(req: { tenant: unknown }) {
  if (!req.tenant) throw new AppError(500, 'TENANT_MISSING', 'El contexto de tenant no fue resuelto');
  return req.tenant as import('../../db/global/schema.js').Tenant;
}

export async function galleryRoutes(app: FastifyInstance): Promise<void> {
  await app.register(fastifyMultipart, {
    limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0 },
  });

  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/gallery',
    { preHandler: tenantGuard, schema: { response: { 200: GalleryListResponse } } },
    async (req) => ({ data: await service.list(requireTenantDb(req)) }),
  );

  // Subir una imagen = crear la fila.
  r.post(
    '/gallery',
    {
      preHandler: tenantGuard,
      schema: {
        consumes: ['multipart/form-data'],
        response: {
          200: GalleryResponse,
          400: ErrorResponse,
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
      const row = await service.createFromUpload(
        requireTenantDb(req),
        requireTenant(req).id,
        buffer,
        file.mimetype,
      );
      return { data: row };
    },
  );

  r.patch(
    '/gallery/reorder',
    { preHandler: tenantGuard, schema: { body: ReorderBody, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await service.reorder(requireTenantDb(req), req.body.ids);
      return reply.status(204).send(null);
    },
  );

  r.patch(
    '/gallery/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdateGalleryBody,
        response: { 200: GalleryResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.updateCaption(requireTenantDb(req), req.params.id, req.body.caption),
    }),
  );

  r.delete(
    '/gallery/:id',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 204: Type.Null(), 404: ErrorResponse } },
    },
    async (req, reply) => {
      await service.remove(requireTenantDb(req), req.params.id);
      return reply.status(204).send(null);
    },
  );
}
