import type { preHandlerHookHandler } from 'fastify';
import { authenticate } from './auth.js';
import { requirePermission } from './permissions.js';
import { requireUnlock } from './section-lock.js';
import { resolveTenant, resolveTenantAllowInactive } from './tenant.js';

export const tenantGuard: preHandlerHookHandler[] = [
  authenticate,
  resolveTenant,
  requirePermission,
];

// Guard para las secciones sensibles (reportes, historial de caja): como
// tenantGuard más el candado por contraseña del tenant. Si el tenant no tiene
// contraseña cargada se comporta igual que tenantGuard.
export const sensitiveGuard: preHandlerHookHandler[] = [
  authenticate,
  resolveTenant,
  requirePermission,
  requireUnlock,
];

// Guard para billing: como tenantGuard pero resuelve también tenants inactivos
// (trial vencido / suscripción cancelada) para que puedan re-suscribirse.
export const billingGuard: preHandlerHookHandler[] = [
  authenticate,
  resolveTenantAllowInactive,
  requirePermission,
];
