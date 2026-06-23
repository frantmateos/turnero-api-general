import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { authenticate } from './auth.js';
import { resolveTenant } from './tenant.js';
import { AppError } from './errors.js';

// Requiere que el usuario haya verificado su email antes de operar el dashboard.
// El valor viene del JWT para no pegar a la DB en cada request.
export async function requireEmailVerified(
  req: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  if (!req.user.emailVerified) {
    throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Verificá tu email para acceder al sistema');
  }
}

// preHandlers para rutas de negocio: JWT válido + email verificado + tenant resuelto.
export const tenantGuard: preHandlerHookHandler[] = [
  authenticate,
  requireEmailVerified,
  resolveTenant,
];
