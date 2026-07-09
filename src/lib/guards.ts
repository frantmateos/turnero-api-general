import type { preHandlerHookHandler } from 'fastify';
import { authenticate } from './auth.js';
import { resolveTenant } from './tenant.js';

export const tenantGuard: preHandlerHookHandler[] = [authenticate, resolveTenant];
