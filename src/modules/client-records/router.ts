import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  ClientRecordResponse,
  FromPresetBody,
  PresetsResponse,
  TemplateResponse,
  UpsertRecordBody,
  UpsertTemplateBody,
} from './schema.js';
import * as service from './service.js';

export async function clientRecordsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  // ── Plantilla de la clínica ──────────────────────────────────────────────
  r.get(
    '/client-records/presets',
    { preHandler: tenantGuard, schema: { response: { 200: PresetsResponse } } },
    async () => ({ data: service.listPresets() }),
  );

  r.get(
    '/client-records/template',
    { preHandler: tenantGuard, schema: { response: { 200: TemplateResponse } } },
    async (req) => ({ data: await service.getTemplate(requireTenantDb(req)) }),
  );

  r.put(
    '/client-records/template',
    {
      preHandler: tenantGuard,
      schema: { body: UpsertTemplateBody, response: { 200: TemplateResponse } },
    },
    async (req) => ({ data: await service.saveTemplate(requireTenantDb(req), req.body) }),
  );

  r.post(
    '/client-records/template/from-preset',
    {
      preHandler: tenantGuard,
      schema: { body: FromPresetBody, response: { 200: TemplateResponse, 400: ErrorResponse } },
    },
    async (req) => ({ data: await service.applyPreset(requireTenantDb(req), req.body.presetKey) }),
  );

  // ── Ficha (anamnesis) por cliente ────────────────────────────────────────
  r.get(
    '/clients/:id/record',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: ClientRecordResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.getClientRecord(requireTenantDb(req), req.params.id) }),
  );

  r.put(
    '/clients/:id/record',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpsertRecordBody,
        response: { 200: ClientRecordResponse, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.saveClientRecord(
        requireTenantDb(req),
        req.params.id,
        req.body.data,
        req.user.userId,
      ),
    }),
  );
}
