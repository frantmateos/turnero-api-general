import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { Errors } from '../../lib/errors.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  CreatePackageTemplateBody,
  PackageTemplateListResponse,
  PackageTemplateResponse,
  UpdatePackageTemplateBody,
} from './schema.js';
import * as service from './service.js';

export async function packageTemplatesRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/package-templates',
    {
      preHandler: tenantGuard,
      schema: { response: { 200: PackageTemplateListResponse } },
    },
    async (req) => ({ data: await service.list(requireTenantDb(req)) }),
  );

  r.get(
    '/package-templates/:id',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: PackageTemplateResponse, 404: ErrorResponse } },
    },
    async (req) => {
      const tpl = await service.getOne(requireTenantDb(req), req.params.id);
      if (!tpl) throw Errors.notFound('Plantilla no encontrada', 'PACKAGE_TEMPLATE_NOT_FOUND');
      return { data: tpl };
    },
  );

  r.post(
    '/package-templates',
    {
      preHandler: tenantGuard,
      schema: {
        body: CreatePackageTemplateBody,
        response: { 200: PackageTemplateResponse, 400: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.create(requireTenantDb(req), req.body) }),
  );

  r.patch(
    '/package-templates/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdatePackageTemplateBody,
        response: { 200: PackageTemplateResponse, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.update(requireTenantDb(req), req.params.id, req.body),
    }),
  );

  r.delete(
    '/package-templates/:id',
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
}
