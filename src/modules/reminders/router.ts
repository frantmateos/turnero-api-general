import type { FastifyInstance, FastifyRequest } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { AppError } from '../../lib/errors.js';
import { tenantGuard } from '../../lib/guards.js';
import {
  MessagesQuery,
  ReminderMessagesResponse,
  ReminderStatsResponse,
  ReminderTemplatesResponse,
  ReminderUsageResponse,
  StatsQuery,
} from './schema.js';
import * as service from './service.js';

// Las queries de este módulo usan el pool crudo del tenant (agregados SQL),
// no el TenantDb de drizzle: se necesita el schemaName resuelto.
function requireTenantSchema(req: FastifyRequest): string {
  if (!req.tenant) {
    throw new AppError(500, 'TENANT_DB_MISSING', 'El contexto de tenant no fue resuelto');
  }
  return req.tenant.schemaName;
}

export async function remindersRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/reminders/stats',
    { preHandler: tenantGuard, schema: { querystring: StatsQuery, response: { 200: ReminderStatsResponse } } },
    async (req) => ({
      data: await service.getStats(requireTenantSchema(req), req.query.from, req.query.to),
    }),
  );

  r.get(
    '/reminders/messages',
    { preHandler: tenantGuard, schema: { querystring: MessagesQuery, response: { 200: ReminderMessagesResponse } } },
    async (req) => ({ data: await service.listMessages(requireTenantSchema(req), req.query) }),
  );

  r.get(
    '/reminders/usage',
    { preHandler: tenantGuard, schema: { response: { 200: ReminderUsageResponse } } },
    async (req) => ({ data: await service.getUsage(requireTenantSchema(req)) }),
  );

  r.get(
    '/reminders/templates',
    { preHandler: tenantGuard, schema: { response: { 200: ReminderTemplatesResponse } } },
    async () => ({ data: service.listTemplates() }),
  );
}
