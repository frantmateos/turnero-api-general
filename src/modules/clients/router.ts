import type { FastifyInstance } from 'fastify';
import { Type } from '@sinclair/typebox';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  ClientListResponse,
  ClientProfileResponse,
  ClientResponse,
  ClientStatsQuery,
  ClientStatsResponse,
  CreateClientBody,
  ListClientsQuery,
  UpdateClientBody,
} from './schema.js';
import * as service from './service.js';

export async function clientsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/clients',
    {
      preHandler: tenantGuard,
      schema: { querystring: ListClientsQuery, response: { 200: ClientListResponse } },
    },
    async (req) => ({ data: await service.list(requireTenantDb(req), req.query) }),
  );

  r.get(
    '/clients/stats',
    {
      preHandler: tenantGuard,
      schema: { querystring: ClientStatsQuery, response: { 200: ClientStatsResponse } },
    },
    async (req) => ({
      data: await service.inactiveStats(requireTenantDb(req), req.query.inactiveSince),
    }),
  );

  r.post(
    '/clients',
    {
      preHandler: tenantGuard,
      schema: { body: CreateClientBody, response: { 200: ClientResponse } },
    },
    async (req) => ({ data: await service.create(requireTenantDb(req), req.body) }),
  );

  r.get(
    '/clients/:id',
    {
      preHandler: tenantGuard,
      schema: { params: IdParam, response: { 200: ClientProfileResponse, 404: ErrorResponse } },
    },
    async (req) => ({ data: await service.profile(requireTenantDb(req), req.params.id) }),
  );

  r.patch(
    '/clients/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: UpdateClientBody,
        response: { 200: ClientResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.update(requireTenantDb(req), req.params.id, req.body) }),
  );

  r.delete(
    '/clients/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        response: { 204: Type.Null(), 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      await service.remove(requireTenantDb(req), req.params.id);
      return reply.status(204).send(null);
    },
  );
}
