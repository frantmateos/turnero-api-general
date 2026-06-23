import type { Tenant } from '../db/global/schema.js';
import type { TenantDb } from '../db/index.js';

export interface JwtPayload {
  userId: string;
  tenantId: string;
  role: string;
  emailVerified: boolean;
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
