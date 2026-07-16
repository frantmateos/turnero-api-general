import * as nodeCrypto from 'node:crypto';
import { config } from '../../config/index.js';
import { AppError, Errors } from '../../lib/errors.js';
import { moduleLogger } from '../../lib/logger.js';
import { encryptSecret, decryptSecret } from '../../lib/crypto.js';
import {
  authorizationUrl,
  exchangeCode,
  refreshAccessToken,
  isMpConnectConfigured,
  type MpOAuthTokens,
} from './oauth.client.js';
import * as repo from './repository.js';

const log = moduleLogger('mp-connect');

// El state del OAuth va firmado (HMAC) y con timestamp: es stateless (no hay que
// guardarlo) y a la vez protege contra CSRF (un tercero no puede forjar un state
// válido para otro tenant) y contra replays viejos (ventana de 10 min).
const STATE_MAX_AGE_MS = 10 * 60 * 1000;

function signState(tenantId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ t: tenantId, n: nodeCrypto.randomBytes(8).toString('hex'), iat: Date.now() }),
  ).toString('base64url');
  const sig = nodeCrypto.createHmac('sha256', config.jwtSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

// Valida el state y devuelve el tenantId, o null si es inválido/vencido.
function verifyState(state: string | undefined): string | null {
  if (!state) return null;
  const [payload, sig] = state.split('.');
  if (!payload || !sig) return null;
  const expected = nodeCrypto.createHmac('sha256', config.jwtSecret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !nodeCrypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      t?: string;
      iat?: number;
    };
    if (!parsed.t || typeof parsed.iat !== 'number') return null;
    if (Date.now() - parsed.iat > STATE_MAX_AGE_MS) return null;
    return parsed.t;
  } catch {
    return null;
  }
}

function expiresAtFrom(tokens: MpOAuthTokens): Date | null {
  return tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : null;
}

export interface MpConnectStatus {
  configured: boolean; // la plataforma tiene MP Connect habilitado
  linked: boolean; // este tenant vinculó su cuenta
  mpUserId?: string;
  connectedAt?: Date;
}

export async function getStatus(tenantId: string): Promise<MpConnectStatus> {
  const configured = isMpConnectConfigured();
  const conn = await repo.findActiveByTenantId(tenantId);
  return conn
    ? { configured, linked: true, mpUserId: conn.mpUserId, connectedAt: conn.connectedAt }
    : { configured, linked: false };
}

// Genera la URL de autorización a la que el frontend redirige al tenant.
export function startAuthorization(tenantId: string): { authUrl: string } {
  if (!isMpConnectConfigured()) {
    throw new AppError(503, 'MP_CONNECT_NOT_CONFIGURED', 'La vinculación con MercadoPago no está disponible');
  }
  return { authUrl: authorizationUrl(signState(tenantId)) };
}

// Callback del OAuth: valida el state, intercambia el code y guarda los tokens
// cifrados. Devuelve el tenantId (para redirigir al front). Lanza si algo falla.
export async function handleCallback(code: string | undefined, state: string | undefined): Promise<string> {
  const tenantId = verifyState(state);
  if (!tenantId) throw Errors.badRequest('State inválido o vencido', 'MP_CONNECT_BAD_STATE');
  if (!code) throw Errors.badRequest('Falta el code de autorización', 'MP_CONNECT_NO_CODE');

  if (!(await repo.tenantExists(tenantId))) {
    throw Errors.notFound('Tenant no encontrado', 'TENANT_NOT_FOUND');
  }

  const tokens = await exchangeCode(code);
  const mpUserId = String(tokens.user_id);

  // Una cuenta de MP no puede quedar vinculada a dos tenants distintos: sería
  // ambiguo a quién le cobra (y un vector para desviar cobros).
  const existing = await repo.findByMpUserId(mpUserId);
  if (existing && existing.tenantId !== tenantId && existing.revokedAt == null) {
    throw Errors.conflict(
      'Esta cuenta de MercadoPago ya está vinculada a otro comercio',
      'MP_ACCOUNT_ALREADY_LINKED',
    );
  }

  await repo.upsertConnection({
    tenantId,
    mpUserId,
    publicKey: tokens.public_key ?? null,
    accessTokenEnc: encryptSecret(tokens.access_token),
    refreshTokenEnc: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
    tokenExpiresAt: expiresAtFrom(tokens),
    scope: tokens.scope ?? null,
  });

  log.info({ tenantId, mpUserId }, 'Cuenta de MercadoPago vinculada');
  return tenantId;
}

export async function disconnect(tenantId: string): Promise<void> {
  await repo.markRevoked(tenantId);
  log.info({ tenantId }, 'Cuenta de MercadoPago desvinculada');
}

// Umbral para refrescar proactivamente el access_token antes de que expire.
const REFRESH_BEFORE_MS = 7 * 24 * 60 * 60 * 1000; // 7 días

// Devuelve un access_token válido del tenant, refrescándolo si está por vencer.
// Lanza MP_NOT_LINKED si el tenant no vinculó su cuenta. Es el punto de entrada
// que usa el módulo de señas para cobrar en nombre del tenant.
export async function getValidAccessToken(tenantId: string): Promise<string> {
  const conn = await repo.findActiveByTenantId(tenantId);
  if (!conn) {
    throw new AppError(409, 'MP_NOT_LINKED', 'El comercio no tiene MercadoPago vinculado');
  }

  const needsRefresh =
    conn.tokenExpiresAt != null && conn.tokenExpiresAt.getTime() - Date.now() < REFRESH_BEFORE_MS;
  if (needsRefresh && conn.refreshTokenEnc) {
    try {
      const tokens = await refreshAccessToken(decryptSecret(conn.refreshTokenEnc));
      await repo.updateTokens(tenantId, {
        accessTokenEnc: encryptSecret(tokens.access_token),
        refreshTokenEnc: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : conn.refreshTokenEnc,
        tokenExpiresAt: expiresAtFrom(tokens),
      });
      log.info({ tenantId }, 'Access token de MercadoPago refrescado');
      return tokens.access_token;
    } catch (err) {
      // Si el refresh falla, seguimos con el token actual (aún puede ser válido);
      // el job de conciliación reintentará. No rompemos el cobro por esto.
      log.warn({ err, tenantId }, 'No se pudo refrescar el token de MercadoPago');
    }
  }

  return decryptSecret(conn.accessTokenEnc);
}
