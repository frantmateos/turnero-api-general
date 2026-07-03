import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { billingGuard } from '../../lib/guards.js';
import { ErrorResponse } from '../../lib/schemas.js';
import { BillingStatusResponse, CancelResponse, SubscribeResponse } from './schema.js';
import * as service from './service.js';

export async function billingRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.post(
    '/billing/subscribe',
    {
      preHandler: billingGuard,
      // Sin body: el alta no lleva input (el payer_email sale del usuario auth).
      schema: {
        response: {
          200: SubscribeResponse,
          400: ErrorResponse,
          409: ErrorResponse,
          502: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.subscribe(req.tenant!, req.user.userId, req.log),
    }),
  );

  r.post(
    '/billing/cancel',
    {
      preHandler: billingGuard,
      schema: { response: { 200: CancelResponse, 403: ErrorResponse, 409: ErrorResponse } },
    },
    async (req) => ({ data: await service.cancel(req.tenant!, req.user.role, req.log) }),
  );

  r.get(
    '/billing/status',
    { preHandler: billingGuard, schema: { response: { 200: BillingStatusResponse } } },
    async (req) => ({ data: await service.getStatus(req.tenant!) }),
  );
}
