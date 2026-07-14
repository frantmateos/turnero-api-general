import { pino, type Logger } from 'pino';
import { config, isDev } from '../config/index.js';

// Convención de niveles (aplicar en todo el backend):
// - error: fallos inesperados que rompen un flujo (500, excepciones, fallo de
//   job, error de red/5xx de MP, excepción en webhook, rollback inesperado).
// - warn:  manejado pero notable (AppError 4xx, rechazo de tarjeta MP, firma de
//   webhook inválida, fallos best-effort, config de prod faltante, tenant inactivo).
// - info:  mutaciones/transiciones de estado exitosas (login, venta creada, pago
//   registrado, caja abierta/cerrada, suscripción creada/cancelada, cambio de
//   estado por webhook, inicio+resumen de job, servidor escuchando).
// - debug: pasos granulares (inicio/commit/rollback de transacción, montos
//   intermedios, metadata de MP — nunca tokens). Apagado en prod por defecto.

// Paths redactados en TODO log (propios y de Fastify). Pino no falla si un path
// no existe. Cubre headers de auth y claves sensibles a nivel raíz y un nivel de
// anidación (la forma habitual de los objetos que logueamos).
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  // Secretos a nivel raíz del objeto logueado.
  'authorization',
  'password',
  'newPassword',
  'passwordHash',
  'token',
  'jwt',
  'accessToken',
  'refreshToken',
  'access_token',
  'refresh_token',
  'cardToken',
  'cardTokenId',
  'card_token_id',
  'payerEmail',
  'payer_email',
  'passwordResetToken',
  'mpAccessToken',
  'mpWebhookSecret',
  // Un nivel de anidación (p. ej. { body: { password } }).
  '*.authorization',
  '*.password',
  '*.newPassword',
  '*.passwordHash',
  '*.token',
  '*.cardTokenId',
  '*.card_token_id',
  '*.payerEmail',
  '*.payer_email',
  '*.passwordResetToken',
] as const;

// Instancia Pino compartida: la usa Fastify (loggerInstance) y todo el código
// fuera de request (jobs, mp.client, email, startup) para emitir JSON con la
// misma config y los mismos redacts.
export const logger: Logger = pino({
  level: config.logLevel,
  redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' },
  ...(isDev
    ? {
        transport: {
          target: 'pino-pretty',
          options: { translateTime: 'SYS:standard', ignore: 'pid,hostname' },
        },
      }
    : {}),
});

// Logger para código sin request: un child que marca el módulo de origen.
export function moduleLogger(module: string): Logger {
  return logger.child({ module });
}
