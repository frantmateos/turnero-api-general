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

// El back_url de MercadoPago exige HTTPS en producción. Por eso en prod exigimos
// APP_URL explícito y rechazamos esquemas no-HTTPS; en dev/test cae a localhost.
function validatedAppUrl(): string {
  if (nodeEnv !== 'production') {
    return process.env.APP_URL ?? 'http://localhost:3000';
  }
  const url = required('APP_URL');
  if (!url.startsWith('https://')) {
    throw new Error('APP_URL debe usar HTTPS en producción (lo exige el back_url de MercadoPago)');
  }
  return url;
}

// MercadoPago — opcional en dev/test, requerido en producción para billing.
function mpVar(name: string): string | undefined {
  return nodeEnv === 'production' ? required(name) : optional(name);
}

// Clave para cifrar en reposo los tokens OAuth de MercadoPago Connect de cada
// tenant (AES-256-GCM en lib/crypto). Debe ser 32 bytes en base64. En prod es
// obligatoria; en dev/test es opcional (sin ella, el cifrado de tokens lanza y
// la vinculación de cuentas queda deshabilitada, patrón Resend/WhatsApp).
function validatedDepositsEncKey(): Buffer | undefined {
  const raw = nodeEnv === 'production' ? required('DEPOSITS_TOKEN_ENC_KEY') : optional('DEPOSITS_TOKEN_ENC_KEY');
  if (!raw) return undefined;
  let key: Buffer;
  try {
    key = Buffer.from(raw, 'base64');
  } catch {
    throw new Error('DEPOSITS_TOKEN_ENC_KEY debe ser base64 válido de 32 bytes');
  }
  if (key.length !== 32) {
    throw new Error('DEPOSITS_TOKEN_ENC_KEY debe decodificar a exactamente 32 bytes (AES-256)');
  }
  return key;
}

// Monto mensual del plan (ARS) que se cobra en la suscripción. Se lee de env
// para no hardcodearlo: un valor de prueba hardcodeado ya llegó a producción
// una vez (cargos de $500 que el antifraude de MP marcaba como card-testing).
// En prod es obligatorio y debe ser un entero > 0; en dev cae a 50000.
function validatedPlanAmount(): number {
  const raw = nodeEnv === 'production' ? required('MP_PLAN_AMOUNT_ARS') : process.env.MP_PLAN_AMOUNT_ARS ?? '50000';
  const amount = Number(raw);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error('MP_PLAN_AMOUNT_ARS debe ser un entero positivo (monto mensual del plan en ARS)');
  }
  return amount;
}

// Límite diario de envíos de WhatsApp. Refleja el tier de destinatarios únicos
// por día del número de Meta (arranca en 250 y Meta lo sube solo con buen
// rating); se ajusta por env a medida que el tier escala.
function validatedWhatsappDailyLimit(): number {
  const raw = process.env.WHATSAPP_DAILY_LIMIT ?? '250';
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error('WHATSAPP_DAILY_LIMIT debe ser un entero positivo');
  }
  return limit;
}

// Cupo mensual de recordatorios por WhatsApp por tenant (lo que incluye el plan
// que paga). Default global 200; cada consultorio puede tener un override en su
// setting `whatsapp_monthly_limit`. Se cuenta por mes calendario (hora ARG).
function validatedWhatsappMonthlyLimit(): number {
  const raw = process.env.WHATSAPP_MONTHLY_LIMIT ?? '200';
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error('WHATSAPP_MONTHLY_LIMIT debe ser un entero positivo');
  }
  return limit;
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
  // URL pública de la API misma (distinta de `appUrl`, que es el frontend).
  // Google OAuth debe redirigir el callback acá, no al frontend. En dev cae al
  // puerto local de la API; en prod, si se usa Google OAuth, debe setearse.
  apiUrl: optional('API_PUBLIC_URL') ?? `http://localhost:${Number(process.env.PORT ?? 3001)}`,
  // Email (Resend) — opcional en dev, requerido en prod
  resendApiKey: optional('RESEND_API_KEY'),
  emailFrom: process.env.EMAIL_FROM ?? 'noreply@kangu.com',
  // Google OAuth — opcional
  googleClientId: optional('GOOGLE_CLIENT_ID'),
  googleClientSecret: optional('GOOGLE_CLIENT_SECRET'),
  // MercadoPago — opcional en dev/test, requerido en prod para billing
  mpAccessToken: mpVar('MP_ACCESS_TOKEN'),
  mpWebhookSecret: mpVar('MP_WEBHOOK_SECRET'),
  mpPlanAmountArs: validatedPlanAmount(),
  // MercadoPago Connect (OAuth) — la app con la que cada tenant vincula SU
  // cuenta MP para cobrar señas a sus pacientes. Es una app DISTINTA de la de
  // billing (que cobra la suscripción SaaS con el token de plataforma).
  mpConnectClientId: optional('MP_CONNECT_CLIENT_ID'),
  mpConnectClientSecret: optional('MP_CONNECT_CLIENT_SECRET'),
  // URI de callback OAuth (debe coincidir EXACTO con la registrada en la app de
  // MP). Default: la URL pública de la API + /mp-connect/callback.
  mpConnectRedirectUri: optional('MP_CONNECT_REDIRECT_URI'),
  // Secret del webhook de pagos de seña — SEPARADO de mpWebhookSecret (billing),
  // porque el webhook de la app Connect es otro endpoint con otra firma.
  mpDepositsWebhookSecret: optional('MP_DEPOSITS_WEBHOOK_SECRET'),
  // Clave AES-256-GCM (base64, 32 bytes) para cifrar los tokens OAuth por tenant.
  depositsTokenEncKey: validatedDepositsEncKey(),
  // WhatsApp Cloud API (Meta) — todas opcionales: sin ellas los recordatorios
  // por WhatsApp quedan deshabilitados a nivel plataforma (patrón Resend).
  whatsappAccessToken: optional('WHATSAPP_ACCESS_TOKEN'),
  whatsappPhoneNumberId: optional('WHATSAPP_PHONE_NUMBER_ID'),
  whatsappWebhookVerifyToken: optional('WHATSAPP_WEBHOOK_VERIFY_TOKEN'),
  whatsappAppSecret: optional('WHATSAPP_APP_SECRET'),
  whatsappDailyLimit: validatedWhatsappDailyLimit(),
  whatsappMonthlyLimit: validatedWhatsappMonthlyLimit(),
  // Object storage S3-compatible (Railway Buckets) para imágenes subidas por el
  // tenant (logo, portada de la página de reservas). Todas opcionales: sin ellas
  // la subida de imágenes queda deshabilitada (el resto del booking funciona).
  // Railway Buckets expone estas variables; también sirve cualquier S3/R2.
  storage: {
    // `.trim()` defensivo: un \n al pegar la credencial rompe la firma (SignatureDoesNotMatch).
    endpoint: optional('S3_ENDPOINT')?.trim(),
    region: (process.env.S3_REGION ?? 'auto').trim(),
    bucket: optional('S3_BUCKET')?.trim(),
    accessKeyId: optional('S3_ACCESS_KEY_ID')?.trim(),
    secretAccessKey: optional('S3_SECRET_ACCESS_KEY')?.trim(),
    // URL pública base desde donde se sirven los objetos (con o sin CDN delante).
    // Ej: https://pub-xxxx.r2.dev (R2) o el dominio del proxy público (Railway).
    publicUrl: optional('S3_PUBLIC_URL')?.trim(),
    // Estilo de URL del cliente S3. path-style (default) sirve para R2/MinIO;
    // Railway Buckets usa virtual-hosted → seteá S3_FORCE_PATH_STYLE=false.
    forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true') !== 'false',
  },
} as const;

// Google OAuth activo en prod pero el callback apunta a localhost: el flujo
// terminaría en un host inalcanzable. Warn (no fatal) para no romper el arranque
// de despliegues que aún no configuraron OAuth del todo.
if (
  config.nodeEnv === 'production' &&
  config.googleClientId &&
  /localhost|127\.0\.0\.1/.test(config.apiUrl)
) {
  console.warn(
    `[config] Google OAuth está activo pero API_PUBLIC_URL apunta a localhost: ${config.apiUrl}. ` +
      'Seteá API_PUBLIC_URL a la URL pública de la API o el callback fallará.',
  );
}

export const isDev = config.nodeEnv === 'development';
export const isProd = config.nodeEnv === 'production';
