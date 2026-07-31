import compress from '@fastify/compress';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import { randomUUID } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance,
} from 'fastify';
import { config } from './config/index.js';
import { closeAll } from './db/index.js';
import { logger } from './lib/logger.js';
import { storageConfigStatus } from './lib/storage.js';
import { AppError, sendError } from './lib/errors.js';
import { tenantPlugin } from './lib/tenant.js';
import { registerJobs } from './jobs/scheduler.js';
import './types/index.js';

import { authRoutes } from './modules/auth/router.js';
import { cashRegisterRoutes } from './modules/cash-register/router.js';
import { clientsRoutes } from './modules/clients/router.js';
import { clientRecordsRoutes } from './modules/client-records/router.js';
import { settingsRoutes } from './modules/settings/router.js';
import { employeesRoutes } from './modules/employees/router.js';
import { productsRoutes } from './modules/products/router.js';
import { reportsRoutes } from './modules/reports/router.js';
import { packagesRoutes } from './modules/packages/router.js';
import { packageTemplatesRoutes } from './modules/package-templates/router.js';
import { treatmentsRoutes } from './modules/treatments/router.js';
import { appointmentsRoutes } from './modules/appointments/router.js';
import { bookingRoutes } from './modules/booking/router.js';
import { teamMembersRoutes } from './modules/team-members/router.js';
import { galleryRoutes } from './modules/gallery/router.js';
import { testimonialsRoutes } from './modules/testimonials/router.js';
import { publicBookingRoutes } from './modules/public-booking/router.js';
import { salesRoutes } from './modules/sales/router.js';
import { billingRoutes } from './modules/billing/router.js';
import { mercadopagoWebhookRoutes } from './modules/billing/webhook.js';
import { whatsappWebhookRoutes } from './modules/reminders/webhook.js';
import { remindersRoutes } from './modules/reminders/router.js';
import { mpConnectRoutes, mpConnectPublicRoutes } from './modules/mp-connect/router.js';
import { depositsRoutes } from './modules/deposits/router.js';
import { usersRoutes } from './modules/users/router.js';
import { mpDepositsWebhookRoutes } from './modules/deposits/webhook.js';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    // Detrás del proxy de Railway/Cloudflare: sin esto req.ip es la IP del
    // proxy y todos los clientes comparten los buckets del rate limit. Usamos un
    // número ACOTADO de hops (no `true`): con `true`, el X-Forwarded-For es
    // client-controlled y un atacante rota su IP para saltear el rate limit de
    // card-testing. Ver config.trustedProxyHops (Railway=1, +Cloudflare=2).
    trustProxy: config.trustedProxyHops,
    // En test desactivamos el logging; fuera de test usamos la instancia Pino
    // compartida (misma config/redacts que los jobs y el resto del código).
    // Cast a FastifyBaseLogger: pasar la instancia pino concreta haría que
    // Fastify infiera el tipo `Logger` (pino) en vez del `FastifyBaseLogger` por
    // defecto, rompiendo la asignación a FastifyInstance en el resto del archivo.
    ...(config.nodeEnv === 'test'
      ? { logger: false }
      : { loggerInstance: logger as FastifyBaseLogger }),
    // Honra un x-request-id entrante (mismo header que usa el webhook de MP) para
    // correlacionar entre servicios; si no viene, genera un UUID.
    requestIdHeader: 'x-request-id',
    requestIdLogLabel: 'reqId',
    genReqId: () => randomUUID(),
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
  // Railway no comprime respuestas de aplicación; los listados/reportes JSON
  // comprimen 5-10x. threshold evita el overhead en respuestas chicas.
  await app.register(compress, { global: true, encodings: ['gzip'], threshold: 1024 });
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
    const ctx = { method: req.method, url: req.url };

    if (error instanceof AppError) {
      // 5xx de negocio: error con stack. 4xx: warn con contexto, sin stack ruidoso.
      if (error.status >= 500) {
        req.log.error({ err: error, code: error.code, ...ctx }, 'AppError 5xx');
      } else {
        req.log.warn({ code: error.code, ...ctx }, error.message);
      }
      return sendError(reply, error.status, error.code, error.message);
    }
    if (error.validation) {
      req.log.warn({ code: 'VALIDATION_ERROR', ...ctx }, error.message);
      return sendError(reply, 400, 'VALIDATION_ERROR', error.message);
    }
    if (error.statusCode === 401) {
      req.log.warn({ code: 'UNAUTHORIZED', ...ctx }, error.message);
      return sendError(reply, 401, 'UNAUTHORIZED', error.message);
    }
    req.log.error({ err: error, code: 'INTERNAL_ERROR', ...ctx }, 'Unhandled error');
    return sendError(reply, 500, 'INTERNAL_ERROR', 'Error interno del servidor');
  });

  app.setNotFoundHandler((_req, reply) => {
    return sendError(reply, 404, 'ROUTE_NOT_FOUND', 'Ruta no encontrada');
  });

  app.get('/health', async () => ({ status: 'ok' }));

  // Webhook público de MercadoPago — sin auth ni resolveTenant, fuera de /api/v1.
  await app.register(mercadopagoWebhookRoutes);

  // Webhook público de WhatsApp (estados de entrega + respuestas de botón).
  await app.register(whatsappWebhookRoutes);

  // Callback OAuth de MercadoPago Connect (vinculación de cuenta del tenant) —
  // público, fuera de /api/v1.
  await app.register(mpConnectPublicRoutes);

  // Webhook público de pagos de seña (app OAuth Connect) — SEPARADO del de
  // billing (otro endpoint, otro secret).
  await app.register(mpDepositsWebhookRoutes);

  if (config.googleClientId && config.googleClientSecret) {
    await registerGoogleOAuth(app);
  }

  await app.register(
    async (instance: FastifyInstance): Promise<void> => {
      await instance.register(authRoutes);
      // Auto-reserva pública (sin auth). Resuelve el tenant por booking_slug
      // dentro de cada handler; NO usa tenantGuard ni el grupo :tenantId.
      await instance.register(publicBookingRoutes);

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
          await tenantInstance.register(clientRecordsRoutes);
          await tenantInstance.register(packagesRoutes);
          await tenantInstance.register(packageTemplatesRoutes);
          await tenantInstance.register(appointmentsRoutes);
          await tenantInstance.register(productsRoutes);
          await tenantInstance.register(salesRoutes);
          await tenantInstance.register(cashRegisterRoutes);
          await tenantInstance.register(reportsRoutes);
          await tenantInstance.register(settingsRoutes);
          await tenantInstance.register(billingRoutes);
          await tenantInstance.register(remindersRoutes);
          await tenantInstance.register(mpConnectRoutes);
          await tenantInstance.register(depositsRoutes);
          await tenantInstance.register(bookingRoutes);
          await tenantInstance.register(teamMembersRoutes);
          await tenantInstance.register(galleryRoutes);
          await tenantInstance.register(testimonialsRoutes);
          await tenantInstance.register(usersRoutes);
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
  const { resolveGoogleUser } = await import('./modules/auth/service.js');
  const { issueRefresh } = await import('./lib/token-store.js');
  const { setRefreshCookie } = await import('./lib/auth.js');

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
    // El callback lo sirve la API, no el frontend: usamos su URL pública propia.
    callbackUri: `${config.apiUrl}/api/v1/auth/google/callback`,
  });

  app.get('/api/v1/auth/google/callback', async (req, reply) => {
    try {
      // @ts-expect-error — googleOAuth2 is decorated dynamically on app
      const tokenRes = await app.googleOAuth2.getAccessTokenFromAuthorizationCodeFlow(req);
      const accessToken: string = (tokenRes.token as { access_token: string }).access_token;

      const profileRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const profile = (await profileRes.json()) as {
        sub: string;
        email: string;
        email_verified?: boolean;
        given_name?: string;
        family_name?: string;
      };

      const user = await resolveGoogleUser(
        {
          sub: profile.sub,
          email: profile.email,
          emailVerified: profile.email_verified === true,
          firstName: profile.given_name ?? '',
          lastName: profile.family_name ?? '',
        },
        req.log,
      );

      if (!user.tenantId) {
        return reply.redirect(`${config.appUrl}/login?error=oauth_failed`);
      }

      // Nada de tokens en la URL (quedarían en historial, logs y Referer):
      // se setea el refresh token como cookie httpOnly y el frontend obtiene
      // su access token con un silent refresh al cargar.
      setRefreshCookie(reply, await issueRefresh(user.id));
      return reply.redirect(`${config.appUrl}/${user.tenantId}/agenda`);
    } catch (err) {
      req.log.error({ err, module: 'google-oauth' }, 'Error en callback de Google OAuth');
      const OAUTH_ERROR_REASONS: Record<string, string> = {
        GOOGLE_EMAIL_NOT_VERIFIED: 'email_not_verified',
        USER_INACTIVE: 'user_inactive',
        INVITE_EXPIRED: 'invite_expired',
      };
      const reason =
        (err instanceof AppError && OAUTH_ERROR_REASONS[err.code]) || 'oauth_failed';
      return reply.redirect(`${config.appUrl}/login?error=${reason}`);
    }
  });
}

async function start(): Promise<void> {
  const app = await buildApp();
  try {
    await app.listen({ port: config.port, host: '0.0.0.0' });
    app.log.info({ port: config.port }, 'Servidor escuchando');
    // Estado del storage de imágenes al arrancar (sin exponer secretos): si falta
    // alguna S3_*, se ve acá directo en el deploy log.
    app.log.info({ storage: storageConfigStatus() }, 'Config de storage de imágenes');
    const tasks = registerJobs();

    // Shutdown ordenado ante SIGTERM/SIGINT (Railway envía SIGTERM en cada
    // deploy): frenar crons, esperar requests en vuelo, cerrar pools de DB.
    let shuttingDown = false;
    const shutdown = (signal: NodeJS.Signals): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      app.log.info({ signal }, 'Apagando servidor');
      void (async () => {
        try {
          for (const task of tasks) void task.stop();
          await app.close();
          await closeAll();
          process.exit(0);
        } catch (err) {
          app.log.error({ err }, 'Error durante el shutdown');
          process.exit(1);
        }
      })();
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  } catch (err) {
    app.log.error({ err }, 'Fallo al iniciar el servidor');
    await closeAll();
    process.exit(1);
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  void start();
}
