import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { tenantGuard } from '../../lib/guards.js';
import { ErrorResponse } from '../../lib/schemas.js';
import {
  InviteUserBody,
  UpdateUserBody,
  UserIdParam,
  UserListResponse,
  UserResponse,
} from './schema.js';
import * as service from './service.js';

// Todo este módulo queda restringido a owner/admin por `requirePermission`:
// /users no está en la allowlist de `staff` (lib/permissions.ts).
export async function usersRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/users',
    { preHandler: tenantGuard, schema: { response: { 200: UserListResponse, 403: ErrorResponse } } },
    async (req) => ({ data: await service.list(req.tenant!.id) }),
  );

  r.post(
    '/users',
    {
      preHandler: tenantGuard,
      config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
      schema: {
        body: InviteUserBody,
        response: { 200: UserResponse, 403: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({ data: await service.invite(req.tenant!, req.body, req.log) }),
  );

  r.patch(
    '/users/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: UserIdParam,
        body: UpdateUserBody,
        response: {
          200: UserResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.update(req.tenant!.id, req.params.id, req.user.userId, req.body, req.log),
    }),
  );

  r.delete(
    '/users/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: UserIdParam,
        response: { 200: UserResponse, 403: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.deactivate(req.tenant!.id, req.params.id, req.user.userId, req.log),
    }),
  );

  r.post(
    '/users/:id/resend-invite',
    {
      preHandler: tenantGuard,
      config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
      schema: {
        params: UserIdParam,
        response: {
          200: UserResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.resendInvite(req.tenant!, req.params.id, req.user.userId, req.log),
    }),
  );
}
