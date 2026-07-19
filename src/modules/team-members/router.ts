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
  CreateTeamMemberBody,
  ImageUploadResponse,
  ReorderBody,
  TeamMemberListResponse,
  TeamMemberResponse,
  UpdateTeamMemberBody,
} from './schema.js';
import * as service from './service.js';

function requireTenant(req: { tenant: unknown }) {
  if (!req.tenant) throw new AppError(500, 'TENANT_MISSING', 'El contexto de tenant no fue resuelto');
  return req.tenant as import('../../db/global/schema.js').Tenant;
}

export async function teamMembersRoutes(app: FastifyInstance): Promise<void> {
  await app.register(fastifyMultipart, {
    limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0 },
  });

  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/team-members',
    { preHandler: tenantGuard, schema: { response: { 200: TeamMemberListResponse } } },
    async (req) => ({ data: await service.list(requireTenantDb(req)) }),
  );

  r.post(
    '/team-members',
    {
      preHandler: tenantGuard,
      schema: { body: CreateTeamMemberBody, response: { 200: TeamMemberResponse } },
    },
    async (req) => ({ data: await service.create(requireTenantDb(req), req.body) }),
  );

  r.patch(
    '/team-members/reorder',
    { preHandler: tenantGuard, schema: { body: ReorderBody, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await service.reorder(requireTenantDb(req), req.body.ids);
      return reply.status(204).send(null);
    },
  );

  r.patch(
    '/team-members/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdateTeamMemberBody,
        response: { 200: TeamMemberResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.update(requireTenantDb(req), req.params.id, req.body) }),
  );

  r.delete(
    '/team-members/:id',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: TeamMemberResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.remove(requireTenantDb(req), req.params.id) }),
  );

  r.post(
    '/team-members/:id/photo',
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
