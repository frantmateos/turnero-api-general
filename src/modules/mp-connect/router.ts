import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import { config } from '../../config/index.js';
import { tenantGuard } from '../../lib/guards.js';
import { Errors } from '../../lib/errors.js';
import { ErrorResponse } from '../../lib/schemas.js';
import {
  MpConnectStatusResponse,
  MpConnectStartResponse,
  MpConnectDisconnectResponse,
} from './schema.js';
import * as service from './service.js';

// Vincular/desvincular una cuenta de cobro es una acción sensible: solo dueños
// y administradores del comercio.
const PRIVILEGED_ROLES = new Set(['owner', 'admin']);

export async function mpConnectRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/mp-connect/status',
    { preHandler: tenantGuard, schema: { response: { 200: MpConnectStatusResponse } } },
    async (req) => ({ data: await service.getStatus(req.tenant!.id) }),
  );

  r.post(
    '/mp-connect/start',
    {
      preHandler: tenantGuard,
      schema: { response: { 200: MpConnectStartResponse, 403: ErrorResponse, 503: ErrorResponse } },
    },
    async (req) => {
      if (!PRIVILEGED_ROLES.has(req.user.role)) {
        throw Errors.forbidden('Solo el dueño o un administrador puede vincular MercadoPago');
      }
      return { data: service.startAuthorization(req.tenant!.id) };
    },
  );

  r.post(
    '/mp-connect/disconnect',
    {
      preHandler: tenantGuard,
      schema: { response: { 200: MpConnectDisconnectResponse, 403: ErrorResponse } },
    },
    async (req) => {
      if (!PRIVILEGED_ROLES.has(req.user.role)) {
        throw Errors.forbidden('Solo el dueño o un administrador puede desvincular MercadoPago');
      }
      await service.disconnect(req.tenant!.id);
      return { data: { linked: false } };
    },
  );
}

// Callback público del OAuth de MercadoPago (sin auth ni tenantGuard). Registrar
// fuera del grupo /api/v1. MP redirige acá con ?code&state tras autorizar.
export async function mpConnectPublicRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();
  r.get(
    '/mp-connect/callback',
    {
      schema: {
        querystring: Type.Object({
          code: Type.Optional(Type.String()),
          state: Type.Optional(Type.String()),
          error: Type.Optional(Type.String()),
        }),
      },
    },
    async (req, reply) => {
      const { code, state } = req.query;
      try {
        const tenantId = await service.handleCallback(code, state);
        return reply.redirect(`${config.appUrl}/${tenantId}/configuracion?mp_connected=1`);
      } catch (err) {
        req.log.warn({ err, module: 'mp-connect' }, 'Fallo en callback de MercadoPago Connect');
        return reply.redirect(`${config.appUrl}/configuracion?mp_error=1`);
      }
    },
  );
}
