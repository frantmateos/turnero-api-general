import type { Tenant } from '../db/global/schema.js';
import type { TenantDb } from '../db/index.js';

export interface JwtPayload {
  userId: string;
  tenantId: string;
  role: string;
  emailVerified: boolean;
  // Presente solo en tokens de propósito acotado (desbloqueo de secciones
  // sensibles, ver lib/section-lock.ts). Un token con scope NO es un token de
  // sesión: `authenticate` lo rechaza.
  scope?: string;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtPayload;
    user: JwtPayload;
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    tenant: Tenant | null;
    tenantDb: TenantDb | null;
  }
}

export type { Tenant, TenantDb };
