import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { billingGuard } from '../../lib/guards.js';
import { ErrorResponse } from '../../lib/schemas.js';
import {
  BillingStatusResponse,
  CancelResponse,
  SubscribeBody,
  SubscribeResponse,
  UpdatePaymentMethodResponse,
} from './schema.js';
import * as service from './service.js';

export async function billingRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.post(
    '/billing/subscribe',
    {
      preHandler: billingGuard,
      // Límite estricto: cada intento asocia una tarjeta en MP. Sin esto, una
      // sesión comprometida podría usar el endpoint para probar tarjetas
      // robadas (card-testing) contra nuestra cuenta de MP.
      config: { rateLimit: { max: 5, timeWindow: '10 minutes' } },
      schema: {
        body: SubscribeBody,
        response: {
          200: SubscribeResponse,
          400: ErrorResponse,
          402: ErrorResponse,
          409: ErrorResponse,
          502: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.subscribe(req.tenant!, req.user.userId, req.body.cardToken, req.log),
    }),
  );

  r.post(
    '/billing/payment-method',
    {
      preHandler: billingGuard,
      // Mismo límite que subscribe: también asocia tarjetas en MP.
      config: { rateLimit: { max: 5, timeWindow: '10 minutes' } },
      schema: {
        body: SubscribeBody,
        response: {
          200: UpdatePaymentMethodResponse,
          400: ErrorResponse,
          402: ErrorResponse,
          409: ErrorResponse,
          502: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.updatePaymentMethod(req.tenant!, req.body.cardToken, req.log),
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
