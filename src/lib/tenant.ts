import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { db, getTenantDb } from '../db/index.js';
import { tenants, type Tenant } from '../db/global/schema.js';
import { AppError } from './errors.js';

// Cache en memoria del lookup de tenant por UUID. TTL de 60 segundos: acota la
// ventana de inconsistencia cuando se desactiva un tenant. Mutaciones conocidas
// invalidan explícitamente vía invalidateTenantCache().
const TENANT_CACHE_TTL_MS = 60_000;

interface CachedTenant {
  tenant: Tenant;
  expiresAt: number;
}

const tenantCache = new Map<string, CachedTenant>();

export function invalidateTenantCache(tenantId?: string): void {
  if (tenantId) tenantCache.delete(tenantId);
  else tenantCache.clear();
}

async function lookupTenantById(id: string): Promise<Tenant | null> {
  const cached = tenantCache.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.tenant;

  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, id)).limit(1);

  if (tenant) {
    tenantCache.set(id, { tenant, expiresAt: Date.now() + TENANT_CACHE_TTL_MS });
  }
  return tenant ?? null;
}

// Exportado para uso en tenant-provisioning y seed.
export { lookupTenantById };

// Resuelve el tenant del request y adjunta req.tenant + req.tenantDb.
// Prioridad: params de URL (:tenantId) > tenantId del JWT.
// Para rutas bajo /api/v1/:tenantId/..., el param de URL es siempre preferido
// y se valida contra el JWT para prevenir acceso cross-tenant.
// El flag `active` se puede togglear manualmente para suspender un consultorio.
async function attachTenant(req: FastifyRequest): Promise<void> {
  const paramTenantId = (req.params as Record<string, string | undefined>)?.tenantId;

  if (paramTenantId) {
    const tenant = await lookupTenantById(paramTenantId);
    if (!tenant) {
      throw new AppError(404, 'TENANT_NOT_FOUND', 'Consultorio no encontrado');
    }
    if (!tenant.active) {
      throw new AppError(403, 'TENANT_INACTIVE', 'Consultorio inactivo');
    }
    if (req.user && req.user.tenantId !== tenant.id) {
      throw new AppError(403, 'CROSS_TENANT_FORBIDDEN', 'No tenés acceso a este consultorio');
    }
    req.tenant = tenant;
    req.tenantDb = getTenantDb(tenant.schemaName);
    req.log = req.log.child({ tenantId: tenant.id });
    return;
  }

  if (req.user?.tenantId) {
    const tenant = await lookupTenantById(req.user.tenantId);
    if (!tenant) {
      throw new AppError(403, 'TENANT_INACTIVE', 'Consultorio inactivo');
    }
    if (!tenant.active) {
      throw new AppError(403, 'TENANT_INACTIVE', 'Consultorio inactivo');
    }
    req.tenant = tenant;
    req.tenantDb = getTenantDb(tenant.schemaName);
    req.log = req.log.child({ tenantId: tenant.id });
    return;
  }

  throw new AppError(400, 'TENANT_MISSING', 'Tenant no identificado');
}

// preHandler estándar: exige que el tenant esté activo.
export function resolveTenant(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  return attachTenant(req);
}

export const tenantPlugin = fp(async (fastify) => {
  fastify.decorateRequest('tenant', null);
  fastify.decorateRequest('tenantDb', null);
});
