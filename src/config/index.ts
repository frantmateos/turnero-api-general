import 'dotenv/config';

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`Falta variable de entorno requerida: ${name}`);
  }
  return value;
}

function optional(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== '' ? value : undefined;
}

const nodeEnv = process.env.NODE_ENV ?? 'development';

const EXAMPLE_JWT_SECRET = 'cambiar_por_secreto_largo_de_al_menos_32_chars';
const MIN_JWT_SECRET_LENGTH = 32;

function validatedJwtSecret(): string {
  const secret = required('JWT_SECRET');
  if (secret === EXAMPLE_JWT_SECRET) {
    throw new Error('JWT_SECRET es el valor de ejemplo: usá un secreto aleatorio propio');
  }
  if (secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET debe tener al menos ${MIN_JWT_SECRET_LENGTH} caracteres`);
  }
  return secret;
}

// En producción exigimos CORS_ORIGIN explícito en lugar de caer silenciosamente
// a localhost (que dejaría al frontend real sin acceso). En dev/test es opcional.
const corsOrigin =
  nodeEnv === 'production'
    ? required('CORS_ORIGIN')
    : process.env.CORS_ORIGIN ?? 'http://localhost:3000';

if (nodeEnv === 'production' && /localhost|127\.0\.0\.1/.test(corsOrigin)) {
  // Excepción: bootstrap previo a la creación del logger (lib/logger importa
  // config → no se puede importar el logger acá sin un ciclo). Queda console.warn.
  console.warn(`[config] CORS_ORIGIN apunta a localhost en producción: ${corsOrigin}`);
}

// En producción exigimos APP_URL explícito por HTTPS; en dev/test cae a localhost.
function validatedAppUrl(): string {
  if (nodeEnv !== 'production') {
    return process.env.APP_URL ?? 'http://localhost:3000';
  }
  const url = required('APP_URL');
  if (!url.startsWith('https://')) {
    throw new Error('APP_URL debe usar HTTPS en producción');
  }
  return url;
}

export const config = {
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: validatedJwtSecret(),
  nodeEnv,
  // Nivel de log. En test silenciamos; en prod default 'info'; configurable por
  // LOG_LEVEL (fatal|error|warn|info|debug|trace|silent).
  logLevel: nodeEnv === 'test' ? 'silent' : process.env.LOG_LEVEL ?? 'info',
  port: Number(process.env.PORT ?? 3001),
  corsOrigin,
  // Cantidad de proxies confiables delante de la app. Fastify toma la IP real
  // saltando exactamente estos hops del X-Forwarded-For; con un número acotado,
  // un atacante NO puede spoofear su IP para saltear el rate limit (card-testing).
  // Railway solo = 1; Cloudflare + Railway = 2. `trustProxy: true` (ilimitado)
  // sería inseguro. Configurable por TRUSTED_PROXY_HOPS.
  trustedProxyHops: Number(process.env.TRUSTED_PROXY_HOPS ?? 1),
  appUrl: validatedAppUrl(),
  // Email (Resend) — opcional en dev, requerido en prod
  resendApiKey: optional('RESEND_API_KEY'),
  emailFrom: process.env.EMAIL_FROM ?? 'noreply@kangu.com',
  // Google OAuth — opcional
  googleClientId: optional('GOOGLE_CLIENT_ID'),
  googleClientSecret: optional('GOOGLE_CLIENT_SECRET'),
} as const;

export const isDev = config.nodeEnv === 'development';
export const isProd = config.nodeEnv === 'production';
