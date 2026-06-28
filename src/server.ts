import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import { Type } from '@sinclair/typebox';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { config, isDev } from './config/index.js';
import { closeAll } from './db/index.js';
import { AppError, sendError } from './lib/errors.js';
import { tenantPlugin } from './lib/tenant.js';
import { registerJobs } from './jobs/scheduler.js';
import './types/index.js';

import { authRoutes } from './modules/auth/router.js';
import { cashRegisterRoutes } from './modules/cash-register/router.js';
import { clientsRoutes } from './modules/clients/router.js';
import { settingsRoutes } from './modules/settings/router.js';
import { employeesRoutes } from './modules/employees/router.js';
import { productsRoutes } from './modules/products/router.js';
import { reportsRoutes } from './modules/reports/router.js';
import { packagesRoutes } from './modules/packages/router.js';
import { packageTemplatesRoutes } from './modules/package-templates/router.js';
import { treatmentsRoutes } from './modules/treatments/router.js';
import { appointmentsRoutes } from './modules/appointments/router.js';
import { salesRoutes } from './modules/sales/router.js';
import { billingRoutes } from './modules/billing/router.js';
import { mercadopagoWebhookRoutes } from './modules/billing/webhook.js';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      config.nodeEnv === 'test'
        ? false
        : isDev
          ? { transport: { target: 'pino-pretty' } }
          : { level: 'info' },
  });

  await app.register(cors, {
    origin: config.corsOrigin,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });
  // El API no sirve HTML (CSP no aplica) y debe ser consumible cross-origin por
  // el frontend. El resto de defaults de Helmet (X-Content-Type-Options,
  // X-Frame-Options, HSTS, etc.) quedan activos.
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
  await app.register(cookie);
  await app.register(jwt, { secret: config.jwtSecret, sign: { expiresIn: '15m' } });

  if (config.nodeEnv !== 'test') {
    await app.register(rateLimit, {
      global: true,
      max: 100,
      timeWindow: '1 minute',
    });
  }

  await app.register(tenantPlugin);

  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (_req, body, done) => {
      const text = typeof body === 'string' ? body.trim() : '';
      if (text === '') {
        done(null, undefined);
        return;
      }
      try {
        done(null, JSON.parse(text));
      } catch {
        done(new AppError(400, 'INVALID_JSON', 'JSON inválido en el body'), undefined);
      }
    },
  );

  app.setErrorHandler((error: FastifyError, req, reply) => {
    if (error instanceof AppError) {
      return sendError(reply, error.status, error.code, error.message);
    }
    if (error.validation) {
      return sendError(reply, 400, 'VALIDATION_ERROR', error.message);
    }
    if (error.statusCode === 401) {
      return sendError(reply, 401, 'UNAUTHORIZED', error.message);
    }
    req.log.error(error);
    return sendError(reply, 500, 'INTERNAL_ERROR', 'Error interno del servidor');
  });

  app.setNotFoundHandler((_req, reply) => {
    return sendError(reply, 404, 'ROUTE_NOT_FOUND', 'Ruta no encontrada');
  });

  app.get('/health', async () => ({ status: 'ok' }));

  // Webhook público de MercadoPago — sin auth ni resolveTenant, fuera de /api/v1.
  await app.register(mercadopagoWebhookRoutes);

  if (config.googleClientId && config.googleClientSecret) {
    await registerGoogleOAuth(app);
  }

  await app.register(
    async (instance: FastifyInstance): Promise<void> => {
      await instance.register(authRoutes);

      await instance.register(
        async (tenantInstance: FastifyInstance): Promise<void> => {
          // Valida :tenantId como UUID en toda ruta de este grupo. Evita que un
          // valor inválido llegue a la DB y explote con un 500 de Postgres:
          // Fastify responde 400 automáticamente. Se mergea en el params schema
          // existente de cada ruta sin tocar los routers de cada módulo.
          tenantInstance.addHook('onRoute', (routeOptions) => {
            const schema = (routeOptions.schema ??= {}) as {
              params?: { properties?: Record<string, unknown> };
            };
            const existingProps = schema.params?.properties ?? {};
            // Type.Object marca todas las props listadas como requeridas, así que
            // tanto tenantId como cualquier param existente (p.ej. id) quedan
            // validados como requeridos.
            schema.params = Type.Object({
              ...existingProps,
              tenantId: Type.String({ format: 'uuid' }),
            });
          });

          await tenantInstance.register(employeesRoutes);
          await tenantInstance.register(treatmentsRoutes);
          await tenantInstance.register(clientsRoutes);
          await tenantInstance.register(packagesRoutes);
          await tenantInstance.register(packageTemplatesRoutes);
          await tenantInstance.register(appointmentsRoutes);
          await tenantInstance.register(productsRoutes);
          await tenantInstance.register(salesRoutes);
          await tenantInstance.register(cashRegisterRoutes);
          await tenantInstance.register(reportsRoutes);
          await tenantInstance.register(settingsRoutes);
          await tenantInstance.register(billingRoutes);
        },
        { prefix: '/:tenantId' },
      );
    },
    { prefix: '/api/v1' },
  );

  return app;
}

async function registerGoogleOAuth(app: FastifyInstance): Promise<void> {
  const { default: oauth2 } = await import('@fastify/oauth2');
  const GOOGLE_CONFIGURATION = oauth2.GOOGLE_CONFIGURATION;
  const { findUserByEmail, findUserByGoogleId, insertOwner } = await import(
    './modules/auth/repository.js'
  );
  const { generateUniqueSlug, schemaNameFor, applyTenantSchemaDdl } = await import(
    './lib/tenant-provisioning.js'
  );
  const { db, sql } = await import('./db/index.js');
  const { tenants, users } = await import('./db/global/schema.js');
  const { issueRefresh } = await import('./lib/token-store.js');

  await app.register(oauth2, {
    name: 'googleOAuth2',
    scope: ['profile', 'email'],
    credentials: {
      client: {
        id: config.googleClientId!,
        secret: config.googleClientSecret!,
      },
      auth: GOOGLE_CONFIGURATION,
    },
    startRedirectPath: '/api/v1/auth/google',
    callbackUri: `${config.appUrl}/api/v1/auth/google/callback`,
  });

  app.get('/api/v1/auth/google/callback', async (req, reply) => {
    try {
      // @ts-expect-error — googleOAuth2 is decorated dynamically on app
      const tokenRes = await app.googleOAuth2.getAccessTokenFromAuthorizationCodeFlow(req);
      const accessToken: string = (tokenRes.token as { access_token: string }).access_token;

      const profileRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const profile = (await profileRes.json()) as {
        sub: string;
        email: string;
        given_name?: string;
        family_name?: string;
      };

      let user = await findUserByGoogleId(profile.sub);
      if (!user) user = await findUserByEmail(profile.email);

      if (user) {
        if (!user.googleId) {
          const { updateUser } = await import('./modules/auth/repository.js');
          await updateUser(user.id, { googleId: profile.sub });
        }
      } else {
        const slug = await generateUniqueSlug(profile.email.split('@')[0] ?? 'consultorio');
        const schemaName = schemaNameFor(slug);

        await sql.unsafe(`CREATE SCHEMA "${schemaName}"`);
        try {
          await db.transaction(async (tx) => {
            const [tenant] = await tx
              .insert(tenants)
              .values({
                name: profile.given_name ?? profile.email,
                schemaName,
                slug,
                plan: 'trial',
                trialEndsAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
                active: true,
              })
              .returning();

            const [newUser] = await tx
              .insert(users)
              .values({
                tenantId: tenant!.id,
                email: profile.email,
                googleId: profile.sub,
                role: 'owner',
                firstName: profile.given_name ?? '',
                lastName: profile.family_name ?? '',
                active: true,
                emailVerified: true,
              })
              .returning();

            user = newUser!;
          });
          await applyTenantSchemaDdl(schemaName);
        } catch (err) {
          await sql.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => undefined);
          throw err;
        }
      }

      if (!user || !user.tenantId) {
        return reply.redirect(`${config.appUrl}/login?error=oauth_failed`);
      }

      const jwtAccessToken = await reply.jwtSign({
        userId: user.id,
        tenantId: user.tenantId,
        role: user.role,
        emailVerified: user.emailVerified,
      });
      const refreshToken = issueRefresh(user.id);

      return reply.redirect(
        `${config.appUrl}/${user.tenantId}/agenda?access_token=${jwtAccessToken}&refresh_token=${refreshToken}`,
      );
    } catch (err) {
      req.log.error(err, 'Google OAuth callback error');
      return reply.redirect(`${config.appUrl}/login?error=oauth_failed`);
    }
  });
}

async function start(): Promise<void> {
  const app = await buildApp();
  try {
    await app.listen({ port: config.port, host: '0.0.0.0' });
    registerJobs();
  } catch (err) {
    app.log.error(err);
    await closeAll();
    process.exit(1);
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  void start();
}
