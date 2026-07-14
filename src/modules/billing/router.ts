import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { isDev } from '../../config/index.js';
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

  // Límite estricto en prod: cada intento crea una preapproval en MP, así que sin
  // esto una sesión comprometida podría spamear suscripciones contra la cuenta.
  // En desarrollo lo aflojamos para poder probar el flujo sin bloquearnos.
  const subscribeRateLimit = isDev
    ? { max: 100, timeWindow: '10 minutes' }
    : { max: 5, timeWindow: '10 minutes' };

  // Alta / reactivación: crea una preapproval `pending` y devuelve el init_point
  // al que el frontend redirige para completar el pago en el sitio de MP.
  r.post(
    '/billing/subscribe',
    {
      preHandler: billingGuard,
      config: { rateLimit: subscribeRateLimit },
      schema: {
        body: SubscribeBody,
        response: {
          200: SubscribeResponse,
          400: ErrorResponse,
          409: ErrorResponse,
          502: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.subscribe(req.tenant!, req.user.userId, req.body.payerEmail, req.log),
    }),
  );

  // Cambio de tarjeta de una suscripción vigente: crea una preapproval `pending`
  // en vuelo; al autorizarse en MP, el webhook la promociona y cancela la vieja.
  r.post(
    '/billing/payment-method',
    {
      preHandler: billingGuard,
      config: { rateLimit: subscribeRateLimit },
      schema: {
        body: SubscribeBody,
        response: {
          200: UpdatePaymentMethodResponse,
          400: ErrorResponse,
          409: ErrorResponse,
          502: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.updatePaymentMethod(req.tenant!, req.body.payerEmail, req.user.userId, req.log),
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
