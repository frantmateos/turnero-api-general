import bcrypt from 'bcrypt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from './errors.js';
import { isProd } from '../config/index.js';
import { currentLocalDate, type TenantDb } from '../db/index.js';
import { findUserById } from '../modules/auth/repository.js';

const SALT_ROUNDS = 12;

// El refresh token viaja en una cookie httpOnly en vez del body/localStorage:
// un XSS no puede leerla. Path acotado a /api/v1/auth para que no acompañe al
// resto de los requests. SameSite=Lax alcanza porque web y API comparten el
// dominio raíz (turnos.* / schedule.*): son same-site.
export const REFRESH_COOKIE = 'refresh_token';
const REFRESH_COOKIE_TTL_S = 7 * 24 * 60 * 60; // debe cubrir el TTL del token (7 días)

const refreshCookieOptions = {
  path: '/api/v1/auth',
  httpOnly: true,
  secure: isProd,
  sameSite: 'lax',
} as const;

export function setRefreshCookie(reply: FastifyReply, token: string): void {
  void reply.setCookie(REFRESH_COOKIE, token, {
    ...refreshCookieOptions,
    maxAge: REFRESH_COOKIE_TTL_S,
  });
}

export function clearRefreshCookie(reply: FastifyReply): void {
  void reply.clearCookie(REFRESH_COOKIE, refreshCookieOptions);
}

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, SALT_ROUNDS);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

// Cache corta del estado de cada usuario (activo + rol). Evita pegarle a la DB
// en cada request pero acota la ventana en la que un usuario desactivado o
// degradado sigue operando con un access token vivo (a lo sumo USER_ACTIVE_TTL_MS).
const USER_ACTIVE_TTL_MS = 30_000;
const activeCache = new Map<string, { active: boolean; role: string; expiresAt: number }>();

async function loadUserState(userId: string): Promise<{ active: boolean; role: string }> {
  const cached = activeCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const user = await findUserById(userId);
  const state = { active: !!user && user.active, role: user?.role ?? '' };
  activeCache.set(userId, { ...state, expiresAt: Date.now() + USER_ACTIVE_TTL_MS });
  return state;
}

// Invalida la cache de estado de un usuario (llamar al desactivarlo).
export function invalidateUserActiveCache(userId: string): void {
  activeCache.delete(userId);
}

// preHandler: exige un JWT válido y que el usuario siga activo. Verificar la
// firma no alcanza: un usuario desactivado conservaría acceso hasta que expire
// su access token. Adjunta request.user vía @fastify/jwt.
export async function authenticate(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  try {
    await req.jwtVerify();
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'Token inválido o ausente');
  }
  // Los tokens de propósito acotado (desbloqueo de secciones) van firmados con
  // el mismo secreto: sin este chequeo servirían como token de sesión.
  if (req.user.scope) {
    throw new AppError(401, 'UNAUTHORIZED', 'Token inválido o ausente');
  }
  const state = await loadUserState(req.user.userId);
  if (!state.active) {
    throw new AppError(401, 'USER_INACTIVE', 'La cuenta no está activa');
  }
  // El rol manda desde la DB, no desde el JWT: si un admin cambia el rol de
  // alguien, el cambio aplica en ≤30s en vez de esperar a que expire su access
  // token (15 min) — o para siempre, si el usuario nunca refresca.
  req.user.role = state.role;
  // Liga userId/role a todos los logs de este request (incluido el de respuesta).
  req.log = req.log.child({ userId: req.user.userId, role: req.user.role });
}

// Garantiza que el tenantDb fue resuelto por el middleware de tenant.
export function requireTenantDb(req: FastifyRequest): TenantDb {
  if (!req.tenantDb) {
    throw new AppError(500, 'TENANT_DB_MISSING', 'El contexto de tenant no fue resuelto');
  }
  return req.tenantDb;
}

// Resolves localDate from the request body/query, falling back to CURRENT_DATE
// on the tenant's pool (timezone: America/Argentina/Buenos_Aires).
export async function resolveLocalDate(req: FastifyRequest, provided?: string): Promise<string> {
  if (provided) return provided;
  if (!req.tenant) throw new AppError(500, 'TENANT_DB_MISSING', 'El contexto de tenant no fue resuelto');
  return currentLocalDate(req.tenant.schemaName);
}
