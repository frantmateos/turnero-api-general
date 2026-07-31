import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  authenticate,
  clearRefreshCookie,
  REFRESH_COOKIE,
  setRefreshCookie,
} from '../../lib/auth.js';
import { AppError } from '../../lib/errors.js';
import { issueRefresh } from '../../lib/token-store.js';
import { ErrorResponse } from '../../lib/schemas.js';
import type { User } from '../../db/global/schema.js';
import {
  acceptInvite,
  getInvite,
  getMe,
  login,
  logout,
  forgotPassword,
  refreshSession,
  registerTenant,
  resetPassword,
} from './service.js';
import {
  AcceptInviteBody,
  ForgotPasswordBody,
  InviteResponse,
  InviteTokenParam,
  ForgotPasswordResponse,
  LoginBody,
  LoginResponse,
  LogoutResponse,
  MeResponse,
  RefreshResponse,
  RegisterTenantBody,
  RegisterResponse,
  ResetPasswordBody,
  ResetPasswordResponse,
} from './schema.js';

// Fuente del refresh token: cookie httpOnly (flujo actual) con fallback al
// body (clientes viejos con el token en localStorage, hasta que expiren).
function refreshTokenFrom(req: FastifyRequest): string | undefined {
  const fromCookie = req.cookies[REFRESH_COOKIE];
  if (fromCookie) return fromCookie;
  const body = req.body as { refreshToken?: unknown } | undefined;
  return typeof body?.refreshToken === 'string' && body.refreshToken !== ''
    ? body.refreshToken
    : undefined;
}

function toPublic(user: User) {
  return {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    role: user.role,
    tenantId: user.tenantId ?? '',
    emailVerified: user.emailVerified,
  };
}

function tenantIdOf(user: User): string {
  if (!user.tenantId) {
    throw new AppError(500, 'USER_WITHOUT_TENANT', 'El usuario no tiene consultorio asociado');
  }
  return user.tenantId;
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  function signAccess(reply: FastifyReply, user: User): Promise<string> {
    return reply.jwtSign({
      userId: user.id,
      tenantId: tenantIdOf(user),
      role: user.role,
      emailVerified: user.emailVerified,
    });
  }

  r.post(
    '/auth/login',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { body: LoginBody, response: { 200: LoginResponse, 401: ErrorResponse } },
    },
    async (req, reply) => {
      const user = await login(req.body.email, req.body.password, req.log);
      const accessToken = await signAccess(reply, user);
      setRefreshCookie(reply, await issueRefresh(user.id));
      return { data: { accessToken, token: accessToken, user: toPublic(user) } };
    },
  );

  r.post(
    '/auth/register',
    {
      config: { rateLimit: { max: 3, timeWindow: '1 hour' } },
      schema: { body: RegisterTenantBody, response: { 200: RegisterResponse, 409: ErrorResponse } },
    },
    async (req, reply) => {
      const { user, tenantId } = await registerTenant(req.body, req.log);
      const accessToken = await signAccess(reply, user);
      setRefreshCookie(reply, await issueRefresh(user.id));
      return { data: { accessToken, token: accessToken, user: toPublic(user), tenantId } };
    },
  );

  r.post(
    '/auth/forgot-password',
    {
      config: { rateLimit: { max: 5, timeWindow: '10 minutes' } },
      schema: { body: ForgotPasswordBody, response: { 200: ForgotPasswordResponse } },
    },
    async (req) => {
      await forgotPassword(req.body.email, req.log);
      return {
        data: { message: 'Si ese email existe en nuestro sistema, te llegará un link en los próximos minutos.' },
      };
    },
  );

  r.post(
    '/auth/reset-password',
    {
      config: { rateLimit: { max: 10, timeWindow: '10 minutes' } },
      schema: {
        body: ResetPasswordBody,
        response: { 200: ResetPasswordResponse, 404: ErrorResponse, 410: ErrorResponse },
      },
    },
    async (req) => {
      await resetPassword(req.body.token, req.body.newPassword, req.log);
      return { data: { ok: true } };
    },
  );

  r.get(
    '/auth/invite/:token',
    {
      config: { rateLimit: { max: 20, timeWindow: '10 minutes' } },
      schema: {
        params: InviteTokenParam,
        response: { 200: InviteResponse, 404: ErrorResponse, 410: ErrorResponse },
      },
    },
    async (req) => ({ data: await getInvite(req.params.token) }),
  );

  // Aceptar la invitación deja al usuario logueado directo: el link del mail ya
  // probó que la casilla es suya, mandarlo de nuevo al login sería un paso al pedo.
  r.post(
    '/auth/accept-invite',
    {
      config: { rateLimit: { max: 10, timeWindow: '10 minutes' } },
      schema: {
        body: AcceptInviteBody,
        response: { 200: LoginResponse, 404: ErrorResponse, 410: ErrorResponse },
      },
    },
    async (req, reply) => {
      const user = await acceptInvite(req.body.token, req.body.password, req.log);
      const accessToken = await signAccess(reply, user);
      setRefreshCookie(reply, await issueRefresh(user.id));
      return { data: { accessToken, token: accessToken, user: toPublic(user) } };
    },
  );

  // Sin body schema: el token llega por cookie httpOnly (o body legacy) y un
  // POST sin body es válido.
  r.post(
    '/auth/refresh',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { response: { 200: RefreshResponse, 401: ErrorResponse } },
    },
    async (req, reply) => {
      const current = refreshTokenFrom(req);
      if (!current) {
        throw new AppError(401, 'INVALID_REFRESH', 'Refresh token inválido o expirado');
      }
      const { user, refreshToken } = await refreshSession(current);
      const accessToken = await signAccess(reply, user);
      setRefreshCookie(reply, refreshToken);
      return { data: { accessToken } };
    },
  );

  r.post(
    '/auth/logout',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { response: { 200: LogoutResponse } },
    },
    async (req, reply) => {
      const current = refreshTokenFrom(req);
      if (current) await logout(current);
      clearRefreshCookie(reply);
      return { data: { ok: true } };
    },
  );

  r.get(
    '/auth/me',
    { preHandler: authenticate, schema: { response: { 200: MeResponse, 401: ErrorResponse } } },
    async (req) => {
      const user = await getMe(req.user.userId);
      return { data: toPublic(user) };
    },
  );
}
