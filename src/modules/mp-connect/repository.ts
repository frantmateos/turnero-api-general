import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { tenants, tenantMpConnections, type TenantMpConnection } from '../../db/global/schema.js';

export interface UpsertConnectionInput {
  tenantId: string;
  mpUserId: string;
  publicKey: string | null;
  accessTokenEnc: string;
  refreshTokenEnc: string | null;
  tokenExpiresAt: Date | null;
  scope: string | null;
}

// Alta o actualización de la vinculación (una fila por tenant, unique tenant_id).
// Re-vincular resetea revoked_at y reemplaza los tokens.
export async function upsertConnection(input: UpsertConnectionInput): Promise<void> {
  await db
    .insert(tenantMpConnections)
    .values({
      tenantId: input.tenantId,
      mpUserId: input.mpUserId,
      publicKey: input.publicKey,
      accessTokenEnc: input.accessTokenEnc,
      refreshTokenEnc: input.refreshTokenEnc,
      tokenExpiresAt: input.tokenExpiresAt,
      scope: input.scope,
      connectedAt: new Date(),
      revokedAt: null,
    })
    .onConflictDoUpdate({
      target: tenantMpConnections.tenantId,
      set: {
        mpUserId: input.mpUserId,
        publicKey: input.publicKey,
        accessTokenEnc: input.accessTokenEnc,
        refreshTokenEnc: input.refreshTokenEnc,
        tokenExpiresAt: input.tokenExpiresAt,
        scope: input.scope,
        connectedAt: new Date(),
        revokedAt: null,
      },
    });
}

// Devuelve la vinculación ACTIVA (no revocada) de un tenant, o null.
export async function findActiveByTenantId(tenantId: string): Promise<TenantMpConnection | null> {
  const [row] = await db
    .select()
    .from(tenantMpConnections)
    .where(and(eq(tenantMpConnections.tenantId, tenantId), isNull(tenantMpConnections.revokedAt)))
    .limit(1);
  return row ?? null;
}

// Busca por user_id de MP (para evitar que una misma cuenta MP quede vinculada a
// dos tenants distintos). Incluye revocadas.
export async function findByMpUserId(mpUserId: string): Promise<TenantMpConnection | null> {
  const [row] = await db
    .select()
    .from(tenantMpConnections)
    .where(eq(tenantMpConnections.mpUserId, mpUserId))
    .limit(1);
  return row ?? null;
}

// Marca la vinculación como revocada (desvincular). Idempotente.
export async function markRevoked(tenantId: string): Promise<void> {
  await db
    .update(tenantMpConnections)
    .set({ revokedAt: new Date() })
    .where(and(eq(tenantMpConnections.tenantId, tenantId), isNull(tenantMpConnections.revokedAt)));
}

// Actualiza solo los tokens tras un refresh proactivo.
export async function updateTokens(
  tenantId: string,
  input: { accessTokenEnc: string; refreshTokenEnc: string | null; tokenExpiresAt: Date | null },
): Promise<void> {
  await db
    .update(tenantMpConnections)
    .set(input)
    .where(eq(tenantMpConnections.tenantId, tenantId));
}

// Confirma que el tenant existe (la FK ya lo garantiza al insertar, pero validar
// antes da un error claro).
export async function tenantExists(tenantId: string): Promise<boolean> {
  const [row] = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return row != null;
}
