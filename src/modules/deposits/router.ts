import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { isDev } from '../../config/index.js';
import { tenantGuard } from '../../lib/guards.js';
import { requireTenantDb } from '../../lib/auth.js';
import { ErrorResponse, IdParam } from '../../lib/schemas.js';
import {
  DepositResponse,
  DepositNullableResponse,
  ManualDepositBody,
  SendDepositBody,
  OkResponse,
} from './schema.js';
import * as service from './service.js';
import { sendLink } from './notify.js';

export async function depositsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  // Crear links de seña genera preferences en MP: rate-limit como en billing.
  const createRateLimit = isDev
    ? { max: 100, timeWindow: '10 minutes' }
    : { max: 20, timeWindow: '10 minutes' };

  // Estado de la seña de un turno.
  r.get(
    '/appointments/:id/deposit',
    { preHandler: tenantGuard, schema: { params: IdParam, response: { 200: DepositNullableResponse } } },
    async (req) => ({ data: await service.getForAppointment(requireTenantDb(req), req.params.id) }),
  );

  // Generar el link de pago de seña por MercadoPago.
  r.post(
    '/appointments/:id/deposit',
    {
      preHandler: tenantGuard,
      config: { rateLimit: createRateLimit },
      schema: {
        params: IdParam,
        response: { 200: DepositResponse, 400: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse, 502: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.createLink(req.tenant!.id, requireTenantDb(req), req.params.id, req.log),
    }),
  );

  // Registrar una seña cobrada por transferencia/efectivo.
  r.post(
    '/appointments/:id/deposit/manual',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: ManualDepositBody,
        response: { 200: DepositResponse, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.registerManual(requireTenantDb(req), req.params.id, req.body, req.log),
    }),
  );

  // Enviar el link de seña por email o WhatsApp.
  r.post(
    '/appointments/:id/deposit/send',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        body: SendDepositBody,
        response: { 200: OkResponse, 400: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => {
      await sendLink(requireTenantDb(req), req.params.id, req.body.channel, req.log);
      return { data: { ok: true } };
    },
  );

  // Reembolsar una seña aprobada.
  r.post(
    '/deposits/:id/refund',
    {
      preHandler: tenantGuard,
      schema: {
        params: IdParam,
        response: { 200: OkResponse, 404: ErrorResponse, 409: ErrorResponse, 502: ErrorResponse },
      },
    },
    async (req) => {
      await service.refund(req.tenant!.id, requireTenantDb(req), req.params.id, req.log);
      return { data: { ok: true } };
    },
  );
}
