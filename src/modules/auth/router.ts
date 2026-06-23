import type { FastifyInstance, FastifyReply } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { authenticate } from '../../lib/auth.js';
import { AppError } from '../../lib/errors.js';
import { issueRefresh } from '../../lib/token-store.js';
import { sendWelcomeEmail } from '../../lib/email.js';
import { ErrorResponse } from '../../lib/schemas.js';
import type { User } from '../../db/global/schema.js';
import {
  getMe,
  login,
  logout,
  forgotPassword,
  refreshSession,
  registerTenant,
  resendVerification,
  resetPassword,
  verifyEmail,
} from './service.js';
import {
  ForgotPasswordBody,
  ForgotPasswordResponse,
  LoginBody,
  LoginResponse,
  LogoutBody,
  LogoutResponse,
  MeResponse,
  RefreshBody,
  RefreshResponse,
  RegisterTenantBody,
  RegisterResponse,
  ResendVerificationBody,
  ResendVerificationResponse,
  ResetPasswordBody,
  ResetPasswordResponse,
  VerifyEmailParams,
  VerifyEmailResponse,
} from './schema.js';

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
      const user = await login(req.body.email, req.body.password);
      const accessToken = await signAccess(reply, user);
      const refreshToken = issueRefresh(user.id);
      return { data: { accessToken, refreshToken, token: accessToken, user: toPublic(user) } };
    },
  );

  r.post(
    '/auth/register',
    {
      config: { rateLimit: { max: 3, timeWindow: '1 hour' } },
      schema: { body: RegisterTenantBody, response: { 200: RegisterResponse, 409: ErrorResponse } },
    },
    async (req) => {
      const result = await registerTenant(req.body);
      return { data: result };
    },
  );

  r.get(
    '/auth/verify-email/:token',
    {
      schema: {
        params: VerifyEmailParams,
        response: {
          200: VerifyEmailResponse,
          404: ErrorResponse,
          410: ErrorResponse,
        },
      },
    },
    async (req, reply) => {
      const { user, tenantId } = await verifyEmail(req.params.token);
      const accessToken = await signAccess(reply, user);
      const refreshToken = issueRefresh(user.id);
      sendWelcomeEmail(user.email, user.firstName, tenantId).catch((err) => {
        console.error('[auth] Error enviando email de bienvenida:', err);
      });
      return { data: { accessToken, refreshToken, tenantId } };
    },
  );

  r.post(
    '/auth/forgot-password',
    {
      config: { rateLimit: { max: 5, timeWindow: '10 minutes' } },
      schema: { body: ForgotPasswordBody, response: { 200: ForgotPasswordResponse } },
    },
    async (req) => {
      await forgotPassword(req.body.email);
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
      await resetPassword(req.body.token, req.body.newPassword);
      return { data: { ok: true } };
    },
  );

  r.post(
    '/auth/resend-verification',
    {
      config: { rateLimit: { max: 5, timeWindow: '5 minutes' } },
      schema: {
        body: ResendVerificationBody,
        response: { 200: ResendVerificationResponse, 429: ErrorResponse },
      },
    },
    async (req) => {
      await resendVerification(req.body.email);
      return { data: { message: 'Si ese email existe y no está verificado, te reenviamos el link.' } };
    },
  );

  r.post(
    '/auth/refresh',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { body: RefreshBody, response: { 200: RefreshResponse, 401: ErrorResponse } },
    },
    async (req, reply) => {
      const { user, refreshToken } = await refreshSession(req.body.refreshToken);
      const accessToken = await signAccess(reply, user);
      return { data: { accessToken, refreshToken } };
    },
  );

  r.post(
    '/auth/logout',
    { schema: { body: LogoutBody, response: { 200: LogoutResponse } } },
    async (req) => {
      logout(req.body.refreshToken);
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
