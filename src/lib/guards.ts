import type { preHandlerHookHandler } from 'fastify';
import { authenticate } from './auth.js';
import { resolveTenant, resolveTenantAllowInactive } from './tenant.js';

export const tenantGuard: preHandlerHookHandler[] = [authenticate, resolveTenant];

// Guard para billing: como tenantGuard pero resuelve también tenants inactivos
// (trial vencido / suscripción cancelada) para que puedan re-suscribirse.
export const billingGuard: preHandlerHookHandler[] = [authenticate, resolveTenantAllowInactive];
