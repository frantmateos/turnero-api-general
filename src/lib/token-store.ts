import * as nodeCrypto from 'node:crypto';
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { db } from '../db/index.js';
import { refreshTokens } from '../db/global/schema.js';
import { moduleLogger } from './logger.js';

// Store de refresh tokens respaldado en Postgres (schema public). El token
// entregado al cliente es un valor opaco aleatorio; acá se guarda solo su
// sha256, así que un dump de la DB no permite usar sesiones ajenas. Sobrevive
// reinicios/deploys y funciona con múltiples instancias.
//
// Rotación con detección de reuso: al rotar, la fila vieja queda marcada con
// revoked_at (no se borra). Si un token ya rotado vuelve a presentarse —señal
// de robo— se revoca la familia completa (toda la cadena de ese login).

const log = moduleLogger('token-store');

const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 días

function hashToken(token: string): string {
  return nodeCrypto.createHash('sha256').update(token).digest('hex');
}

function newOpaqueToken(): string {
  return nodeCrypto.randomBytes(32).toString('base64url');
}

// Emite un nuevo refresh token para un usuario (inicia una familia nueva).
export async function issueRefresh(userId: string): Promise<string> {
  const token = newOpaqueToken();
  await db.insert(refreshTokens).values({
    userId,
    tokenHash: hashToken(token),
    familyId: nodeCrypto.randomUUID(),
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
  });
  return token;
}

// Valida y rota un refresh token: revoca el actual y emite uno nuevo en la
// misma familia. Devuelve null si el token no existe, venció, o ya había sido
// rotado — en este último caso revoca la familia entera (reuso = robo).
export async function rotateRefresh(
  token: string,
): Promise<{ token: string; userId: string } | null> {
  const now = new Date();

  // Revocación condicional: solo gana quien encuentra la fila viva. Ante dos
  // refresh concurrentes con el mismo token, el segundo cae al camino de reuso.
  const [current] = await db
    .update(refreshTokens)
    .set({ revokedAt: now })
    .where(and(eq(refreshTokens.tokenHash, hashToken(token)), isNull(refreshTokens.revokedAt)))
    .returning();

  if (!current) {
    // ¿Existe pero ya estaba revocado? Entonces es un reuso: revocar la familia.
    const [reused] = await db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, hashToken(token)))
      .limit(1);
    if (reused) {
      log.warn(
        { userId: reused.userId, familyId: reused.familyId },
        'Reuso de refresh token rotado: familia revocada',
      );
      await db
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(and(eq(refreshTokens.familyId, reused.familyId), isNull(refreshTokens.revokedAt)));
    }
    return null;
  }

  if (current.expiresAt <= now) return null;

  const next = newOpaqueToken();
  await db.insert(refreshTokens).values({
    userId: current.userId,
    tokenHash: hashToken(next),
    familyId: current.familyId,
    expiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
  });
  return { token: next, userId: current.userId };
}

// Revoca un refresh token puntual (logout). Idempotente.
export async function revokeRefresh(token: string): Promise<void> {
  await db
    .update(refreshTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(refreshTokens.tokenHash, hashToken(token)), isNull(refreshTokens.revokedAt)));
}

// Revoca todos los refresh tokens de un usuario (p.ej. al resetear la
// contraseña, desactivarlo o ante sospecha de compromiso).
export async function revokeAllForUser(userId: string): Promise<void> {
  await db
    .update(refreshTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
}

// Borra filas que ya no aportan: vencidas o revocadas hace más de 30 días
// (se retienen un tiempo revocadas para poder auditar reusos). Corre en un
// job diario.
export async function purgeExpired(): Promise<number> {
  const now = Date.now();
  const revokedCutoff = new Date(now - 30 * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(refreshTokens)
    .where(
      or(
        lt(refreshTokens.expiresAt, new Date(now)),
        lt(refreshTokens.revokedAt, revokedCutoff),
      ),
    )
    .returning({ id: refreshTokens.id });
  return deleted.length;
}

// Solo para tests: vacía el store.
export async function _clearAll(): Promise<void> {
  await db.delete(refreshTokens);
}
