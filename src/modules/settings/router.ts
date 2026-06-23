import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { SettingsResponse, UpdateSettingsBody } from './schema.js';
import * as service from './service.js';

export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/settings',
    { preHandler: tenantGuard, schema: { response: { 200: SettingsResponse } } },
    async (req) => ({ data: await service.get(requireTenantDb(req)) }),
  );

  r.patch(
    '/settings',
    {
      preHandler: tenantGuard,
      schema: { body: UpdateSettingsBody, response: { 200: SettingsResponse } },
    },
    async (req) => ({ data: await service.update(requireTenantDb(req), req.body) }),
  );
}
