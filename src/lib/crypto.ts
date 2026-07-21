import * as nodeCrypto from 'node:crypto';
import { config } from '../config/index.js';
import { AppError } from './errors.js';

// Cifrado simétrico reversible para secretos de alto valor que hay que
// RECUPERAR (a diferencia de token-store, que hashea one-way los refresh tokens
// de sesión). Se usa para los access/refresh tokens OAuth de MercadoPago Connect
// de cada tenant: se guardan cifrados en la DB y se descifran al llamar a la API
// de MP en nombre del tenant.
//
// AES-256-GCM: cifrado autenticado (confidencialidad + integridad). El formato
// serializado es `ivB64:tagB64:ctB64` — IV aleatorio de 12 bytes (recomendado
// para GCM), tag de autenticación de 16 bytes, y el ciphertext. La clave (32
// bytes) viene de config.depositsTokenEncKey (env DEPOSITS_TOKEN_ENC_KEY).

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // 96 bits, tamaño recomendado para GCM

function requireKey(): Buffer {
  const key = config.depositsTokenEncKey;
  if (!key) {
    // Sin clave configurada no se pueden guardar/leer tokens de MP Connect: la
    // vinculación de cuentas queda deshabilitada (igual que Resend/WhatsApp sin
    // sus vars). En prod la clave es obligatoria (falla al arrancar).
    throw new AppError(500, 'ENCRYPTION_NOT_CONFIGURED', 'El cifrado de tokens no está configurado');
  }
  return key;
}

// Cifra un texto plano y devuelve el payload serializado `iv:tag:ct` (base64).
export function encryptSecret(plaintext: string): string {
  const key = requireKey();
  const iv = nodeCrypto.randomBytes(IV_LENGTH);
  const cipher = nodeCrypto.createCipheriv(ALGORITHM, key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

// Descifra un payload `iv:tag:ct` producido por encryptSecret. Lanza si la
// integridad no valida (tag incorrecto) o el formato es inválido.
export function decryptSecret(payload: string): string {
  const key = requireKey();
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new AppError(500, 'DECRYPTION_FAILED', 'Formato de secreto cifrado inválido');
  }
  const ivB64 = parts[0]!;
  const tagB64 = parts[1]!;
  const ctB64 = parts[2]!;
  try {
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    const ct = Buffer.from(ctB64, 'base64');
    const decipher = nodeCrypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    throw new AppError(500, 'DECRYPTION_FAILED', 'No se pudo descifrar el secreto');
  }
}

// True si el cifrado está configurado (hay clave). La UI/servicio lo usan para
// habilitar o no la vinculación de MercadoPago.
export function isEncryptionConfigured(): boolean {
  return config.depositsTokenEncKey != null;
}
