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
// Cache separado para el lookup público por booking_slug. Mismo TTL. Se invalida
// entero al editar el slug de cualquier tenant (evento poco frecuente).
const bookingSlugCache = new Map<string, CachedTenant>();

export function invalidateTenantCache(tenantId?: string): void {
  if (tenantId) tenantCache.delete(tenantId);
  else tenantCache.clear();
}

// Invalida el cache de resolución por booking_slug. Se llama al crear/editar el
// slug público desde el módulo de configuración de reservas.
export function invalidateBookingSlugCache(): void {
  bookingSlugCache.clear();
}

// Resuelve un tenant por su booking_slug público (auto-reserva). Espeja
// lookupTenantById pero contra la columna booking_slug. Usado por las rutas
// públicas sin auth, por eso NO adjunta req.user ni valida cross-tenant.
export async function lookupTenantByBookingSlug(slug: string): Promise<Tenant | null> {
  const cached = bookingSlugCache.get(slug);
  if (cached && cached.expiresAt > Date.now()) return cached.tenant;

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.bookingSlug, slug))
    .limit(1);

  if (tenant) {
    bookingSlugCache.set(slug, { tenant, expiresAt: Date.now() + TENANT_CACHE_TTL_MS });
  }
  return tenant ?? null;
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

// Construye el error apropiado para un tenant inactivo. Diferencia el motivo
// para que el frontend pueda mostrar pantallas específicas según el código.
// Prioridad: trial vencido > suscripción cancelada > pago en mora > genérico.
function inactiveTenantError(tenant: Tenant): AppError {
  if (tenant.plan === 'trial' && tenant.trialEndsAt && tenant.trialEndsAt < new Date()) {
    return new AppError(403, 'TRIAL_EXPIRED', 'Tu período de prueba ha vencido');
  }
  if (tenant.subscriptionStatus === 'canceled') {
    return new AppError(403, 'SUBSCRIPTION_CANCELED', 'Tu suscripción fue cancelada');
  }
  if (tenant.subscriptionStatus === 'past_due') {
    return new AppError(403, 'PAYMENT_PAST_DUE', 'Hay un problema con tu pago');
  }
  return new AppError(403, 'TENANT_INACTIVE', 'Consultorio inactivo o trial vencido');
}

// Resuelve el tenant del request y adjunta req.tenant + req.tenantDb.
// Prioridad: params de URL (:tenantId) > tenantId del JWT.
// Para rutas bajo /api/v1/:tenantId/..., el param de URL es siempre preferido
// y se valida contra el JWT para prevenir acceso cross-tenant.
// `allowInactive` omite el chequeo de tenant activo: lo usa billing para que un
// consultorio con trial vencido o suscripción cancelada pueda re-suscribirse.
async function attachTenant(req: FastifyRequest, allowInactive: boolean): Promise<void> {
  const paramTenantId = (req.params as Record<string, string | undefined>)?.tenantId;

  if (paramTenantId) {
    const tenant = await lookupTenantById(paramTenantId);
    if (!tenant) {
      throw new AppError(404, 'TENANT_NOT_FOUND', 'Consultorio no encontrado');
    }
    if (!tenant.active && !allowInactive) {
      throw inactiveTenantError(tenant);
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
    if (!tenant.active && !allowInactive) {
      throw inactiveTenantError(tenant);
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
  return attachTenant(req, false);
}

// preHandler para billing: resuelve el tenant aunque esté inactivo (mantiene la
// validación cross-tenant), permitiendo suscribirse tras un trial vencido.
export function resolveTenantAllowInactive(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  return attachTenant(req, true);
}

export const tenantPlugin = fp(async (fastify) => {
  fastify.decorateRequest('tenant', null);
  fastify.decorateRequest('tenantDb', null);
});
