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
import { getStatus } from './service.js';
import * as payments from './payments-service.js';

export async function billingRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  // Límite estricto en prod: cada intento asocia una tarjeta en MP, así que sin
  // esto una sesión comprometida podría hacer card-testing contra nuestra cuenta.
  // En desarrollo lo aflojamos para poder probar el flujo sin bloquearnos.
  const cardRateLimit = isDev
    ? { max: 100, timeWindow: '10 minutes' }
    : { max: 5, timeWindow: '10 minutes' };

  r.post(
    '/billing/subscribe',
    {
      preHandler: billingGuard,
      config: { rateLimit: cardRateLimit },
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
      data: await payments.subscribe(
        req.tenant!,
        req.user.userId,
        { cardToken: req.body.cardToken, deviceId: req.body.deviceId, dni: req.body.dni },
        req.log,
      ),
    }),
  );

  r.post(
    '/billing/payment-method',
    {
      preHandler: billingGuard,
      config: { rateLimit: cardRateLimit },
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
      data: await payments.updatePaymentMethod(
        req.tenant!,
        req.user.userId,
        { cardToken: req.body.cardToken, deviceId: req.body.deviceId, dni: req.body.dni },
        req.log,
      ),
    }),
  );

  r.post(
    '/billing/cancel',
    {
      preHandler: billingGuard,
      schema: { response: { 200: CancelResponse, 403: ErrorResponse, 409: ErrorResponse } },
    },
    async (req) => ({ data: await payments.cancel(req.tenant!, req.user.role, req.log) }),
  );

  r.get(
    '/billing/status',
    { preHandler: billingGuard, schema: { response: { 200: BillingStatusResponse } } },
    async (req) => ({ data: await getStatus(req.tenant!) }),
  );
}
