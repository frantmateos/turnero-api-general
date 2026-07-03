import type { FastifyInstance } from 'fastify';
import { Type } from '@sinclair/typebox';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb, resolveLocalDate } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse } from '../../lib/schemas.js';
import {
  CreateSaleBody,
  ListSalesQuery,
  PendingSalesResponse,
  RecordSalePaymentBody,
  SaleIdParam,
  SaleListResponse,
  SaleResponse,
} from './schema.js';
import * as service from './service.js';

export async function salesRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/sales',
    {
      preHandler: tenantGuard,
      schema: { querystring: ListSalesQuery, response: { 200: SaleListResponse } },
    },
    async (req) => ({ data: await service.list(requireTenantDb(req), req.query) }),
  );

  // Registered before any parameterized route to avoid collisions.
  r.get(
    '/sales/pending',
    {
      preHandler: tenantGuard,
      schema: {
        querystring: Type.Object({ clientId: Type.Optional(Type.String({ format: 'uuid' })) }),
        response: { 200: PendingSalesResponse },
      },
    },
    async (req) => ({
      data: await service.pendingSales(
        requireTenantDb(req),
        req.query.clientId ? { clientId: req.query.clientId } : undefined,
      ),
    }),
  );

  r.post(
    '/sales',
    {
      preHandler: tenantGuard,
      schema: {
        body: CreateSaleBody,
        response: { 200: SaleResponse, 400: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.create(requireTenantDb(req), { ...req.body, localDate: await resolveLocalDate(req, req.body.localDate) }, req.log) }),
  );

  r.patch(
    '/sales/:id/payment',
    {
      preHandler: tenantGuard,
      schema: {
        params: SaleIdParam,
        body: RecordSalePaymentBody,
        response: {
          200: SaleResponse,
          400: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.recordPayment(requireTenantDb(req), req.params.id, { ...req.body, localDate: await resolveLocalDate(req, req.body.localDate) }, req.log),
    }),
  );

  r.delete(
    '/sales/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: SaleIdParam,
        response: {
          204: Type.Null(),
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req, reply) => {
      await service.deleteSale(
        requireTenantDb(req),
        req.params.id,
        req.user.role,
        await resolveLocalDate(req, undefined),
        req.log,
      );
      return reply.status(204).send(null);
    },
  );
}
