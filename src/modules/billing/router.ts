import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { isDev } from '../../config/index.js';
import { billingGuard } from '../../lib/guards.js';
import { ErrorResponse } from '../../lib/schemas.js';
import {
  BillingStatusResponse,
  CancelResponse,
  ChargeBody,
  ChargeResponse,
  SaveCardBody,
  SaveCardResponse,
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

  // Paso 1 del alta / cambio de tarjeta: guarda la tarjeta bajo el customer.
  r.post(
    '/billing/card',
    {
      preHandler: billingGuard,
      config: { rateLimit: cardRateLimit },
      schema: {
        body: SaveCardBody,
        response: {
          200: SaveCardResponse,
          400: ErrorResponse,
          409: ErrorResponse,
          502: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await payments.saveCardStep(
        req.tenant!,
        req.user.userId,
        { cardToken: req.body.cardToken },
        req.log,
      ),
    }),
  );

  // Paso 2: cobra con la tarjeta guardada + CVV (alta o recuperación de mora).
  r.post(
    '/billing/charge',
    {
      preHandler: billingGuard,
      config: { rateLimit: cardRateLimit },
      schema: {
        body: ChargeBody,
        response: {
          200: ChargeResponse,
          400: ErrorResponse,
          409: ErrorResponse,
          502: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await payments.chargeStep(
        req.tenant!,
        req.user.userId,
        { chargeToken: req.body.chargeToken, deviceId: req.body.deviceId, dni: req.body.dni },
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
