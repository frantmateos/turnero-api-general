import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import { AppError } from './errors.js';

// Candado de secciones sensibles (reportes + totales de caja). Es un secreto
// compartido del consultorio, no una credencial de usuario: cualquiera con
// sesión válida puede desbloquear si sabe la contraseña, y quien no la sabe no
// ve los números aunque esté logueado. La contraseña se carga a mano en
// `public.tenants.reports_password`; si es NULL la sección no tiene candado.
//
// El desbloqueo NO viaja en la sesión: se cambia una vez por la contraseña
// (POST /reports/unlock) por un token corto que el front manda en este header.
// Así la contraseña se transmite una sola vez y el desbloqueo caduca solo.

export const UNLOCK_HEADER = 'x-section-unlock';
export const UNLOCK_SCOPE = 'section-unlock';
export const UNLOCK_TTL = '30m';

// La sección tiene candado solo si el tenant tiene contraseña cargada.
export function isSectionProtected(req: FastifyRequest): boolean {
  return !!req.tenant?.reportsPassword;
}

// Comparación en tiempo constante: sha256 de ambos lados para que los buffers
// midan siempre lo mismo (timingSafeEqual tira si difieren en largo, y ese
// throw ya filtraría el largo de la contraseña).
export function matchesSectionPassword(plain: string, expected: string): boolean {
  const digest = (v: string): Buffer => createHash('sha256').update(v).digest();
  return timingSafeEqual(digest(plain), digest(expected));
}

// Firma el token de desbloqueo. Reusa el secreto de JWT pero lleva `scope`, y
// `authenticate` rechaza cualquier token con scope: un token de desbloqueo no
// sirve como token de sesión ni al revés.
export function signUnlockToken(req: FastifyRequest): string {
  return req.server.jwt.sign(
    {
      userId: req.user.userId,
      tenantId: req.user.tenantId,
      role: req.user.role,
      emailVerified: req.user.emailVerified,
      scope: UNLOCK_SCOPE,
    },
    { expiresIn: UNLOCK_TTL },
  );
}

// ¿Este request puede ver los datos sensibles? Sin candado siempre sí; con
// candado, solo con un token de desbloqueo vigente del mismo tenant.
export function isUnlocked(req: FastifyRequest): boolean {
  if (!isSectionProtected(req)) return true;

  const header = req.headers[UNLOCK_HEADER];
  const token = typeof header === 'string' ? header : undefined;
  if (!token) return false;

  try {
    const payload = req.server.jwt.verify<{ scope?: string; tenantId: string }>(token);
    return payload.scope === UNLOCK_SCOPE && payload.tenantId === req.tenant?.id;
  } catch {
    return false;
  }
}

// preHandler para endpoints que se bloquean enteros (reportes, historial de
// caja). Los que solo ocultan una parte de la respuesta usan isUnlocked().
export const requireUnlock: preHandlerHookHandler = async (req) => {
  if (!isUnlocked(req)) {
    throw new AppError(403, 'SECTION_LOCKED', 'Esta sección requiere contraseña');
  }
};
