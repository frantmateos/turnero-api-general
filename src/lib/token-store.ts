import * as nodeCrypto from 'node:crypto';

// Store en memoria de refresh tokens. El refresh token entregado al cliente es
// un valor opaco aleatorio (uuid) que actúa como clave de esta tabla; no es un
// JWT, así que solo es válido mientras exista acá. Esto permite revocación real
// (logout, rotación) y expulsar tokens robados.
//
// CAVEAT: al ser en memoria, los tokens se pierden en cada reinicio (el usuario
// debe volver a loguearse) y NO se comparte entre múltiples instancias del
// proceso. Migrar a Redis cuando haya más de una instancia.

const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 días

interface RefreshEntry {
  userId: string;
  expiresAt: number;
}

const store = new Map<string, RefreshEntry>();

// Elimina entradas vencidas. Se invoca de forma perezosa en cada operación para
// no necesitar un timer; el costo es proporcional a las entradas vivas.
function purgeExpired(now: number): void {
  for (const [token, entry] of store) {
    if (entry.expiresAt <= now) store.delete(token);
  }
}

// Emite un nuevo refresh token para un usuario.
export function issueRefresh(userId: string): string {
  const now = Date.now();
  purgeExpired(now);
  const token = nodeCrypto.randomUUID();
  store.set(token, { userId, expiresAt: now + REFRESH_TTL_MS });
  return token;
}

// Valida y rota un refresh token: invalida el actual y emite uno nuevo para el
// mismo usuario. Devuelve null si el token no existe o venció (uso inválido).
export function rotateRefresh(token: string): { token: string; userId: string } | null {
  const now = Date.now();
  const entry = store.get(token);
  if (!entry || entry.expiresAt <= now) {
    if (entry) store.delete(token);
    return null;
  }
  store.delete(token);
  const next = nodeCrypto.randomUUID();
  store.set(next, { userId: entry.userId, expiresAt: now + REFRESH_TTL_MS });
  return { token: next, userId: entry.userId };
}

// Revoca un refresh token puntual (logout). Idempotente.
export function revokeRefresh(token: string): void {
  store.delete(token);
}

// Revoca todos los refresh tokens de un usuario (p.ej. al desactivarlo o ante
// sospecha de compromiso).
export function revokeAllForUser(userId: string): void {
  for (const [token, entry] of store) {
    if (entry.userId === userId) store.delete(token);
  }
}

// Solo para tests: vacía el store.
export function _clearAll(): void {
  store.clear();
}
