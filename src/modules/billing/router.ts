import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { billingGuard } from '../../lib/guards.js';
import { ErrorResponse } from '../../lib/schemas.js';
import {
  BillingStatusResponse,
  CancelResponse,
  SubscribeResponse,
  SubscribeAuthorizedBody,
  SubscribeAuthorizedResponse,
  UpdatePaymentMethodBody,
  UpdatePaymentMethodResponse,
} from './schema.js';
import * as service from './service.js';

export async function billingRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.post(
    '/billing/subscribe',
    {
      preHandler: billingGuard,
      schema: { response: { 200: SubscribeResponse, 404: ErrorResponse, 409: ErrorResponse } },
    },
    async (req) => ({ data: await service.subscribe(req.tenant!, req.log) }),
  );

  r.post(
    '/billing/subscribe/authorized',
    {
      preHandler: billingGuard,
      schema: {
        body: SubscribeAuthorizedBody,
        response: { 200: SubscribeAuthorizedResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.subscribeAuthorized(
        req.tenant!,
        req.body.cardTokenId,
        req.log,
        req.body.payerEmail,
      ),
    }),
  );

  r.put(
    '/billing/payment-method',
    {
      preHandler: billingGuard,
      schema: {
        body: UpdatePaymentMethodBody,
        response: { 200: UpdatePaymentMethodResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.updatePaymentMethod(req.tenant!, req.body.cardTokenId, req.log),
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
