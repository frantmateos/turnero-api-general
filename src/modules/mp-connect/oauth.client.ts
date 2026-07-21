import { config } from '../../config/index.js';
import { AppError } from '../../lib/errors.js';
import { moduleLogger } from '../../lib/logger.js';

const log = moduleLogger('mp-connect');

const MP_BASE_URL = 'https://api.mercadopago.com';

// Respuesta del endpoint OAuth de MercadoPago (authorization_code y refresh_token
// devuelven la misma forma). El access_token dura 180 días; el refresh_token
// permite renovarlo sin re-autorización (scope offline_access).
export interface MpOAuthTokens {
  access_token: string;
  refresh_token?: string;
  user_id: number;
  expires_in: number; // segundos
  scope?: string;
  public_key?: string;
  token_type?: string;
}

// URL de callback OAuth. Debe coincidir EXACTO con la registrada en la app de MP.
export function redirectUri(): string {
  return config.mpConnectRedirectUri ?? `${config.apiUrl}/mp-connect/callback`;
}

// True si MP Connect está configurado (client id/secret + clave de cifrado).
export function isMpConnectConfigured(): boolean {
  return (
    config.mpConnectClientId != null &&
    config.mpConnectClientSecret != null &&
    config.depositsTokenEncKey != null
  );
}

// Construye la URL de autorización a la que se redirige al tenant para que
// vincule su cuenta de MercadoPago.
export function authorizationUrl(state: string): string {
  if (!config.mpConnectClientId) {
    throw new AppError(500, 'MP_CONNECT_NOT_CONFIGURED', 'MercadoPago Connect no está configurado');
  }
  const params = new URLSearchParams({
    client_id: config.mpConnectClientId,
    response_type: 'code',
    platform_id: 'mp',
    state,
    redirect_uri: redirectUri(),
  });
  return `https://auth.mercadopago.com/authorization?${params.toString()}`;
}

async function tokenRequest(body: Record<string, string>): Promise<MpOAuthTokens> {
  if (!config.mpConnectClientId || !config.mpConnectClientSecret) {
    throw new AppError(500, 'MP_CONNECT_NOT_CONFIGURED', 'MercadoPago Connect no está configurado');
  }
  let res: Response;
  try {
    res = await fetch(`${MP_BASE_URL}/oauth/token`, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_id: config.mpConnectClientId,
        client_secret: config.mpConnectClientSecret,
        ...body,
      }),
    });
  } catch (err) {
    log.error({ err, op: '/oauth/token' }, 'Error de red en OAuth de MercadoPago');
    throw new AppError(502, 'MP_API_ERROR', 'Error comunicándose con MercadoPago');
  }
  if (!res.ok) {
    // No logueamos el body crudo (puede traer el code/tokens); solo el status.
    log.warn({ status: res.status, op: '/oauth/token' }, 'Respuesta no-ok en OAuth de MercadoPago');
    throw new AppError(502, 'MP_OAUTH_ERROR', 'No se pudo completar la vinculación con MercadoPago');
  }
  return (await res.json()) as MpOAuthTokens;
}

// Intercambia el `code` (vive 10 min) por tokens. El redirect_uri debe coincidir
// EXACTO con el usado al generar la URL de autorización.
export function exchangeCode(code: string): Promise<MpOAuthTokens> {
  return tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
  });
}

// Renueva el access_token usando el refresh_token (sin re-autorización).
export function refreshAccessToken(refreshToken: string): Promise<MpOAuthTokens> {
  return tokenRequest({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
}
