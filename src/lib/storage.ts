import { randomUUID } from 'node:crypto';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from '../config/index.js';
import { AppError } from './errors.js';
import { moduleLogger } from './logger.js';

// Adaptador de object storage S3-compatible (Railway Buckets / Cloudflare R2 / S3).
// Se usa para las imágenes que sube el tenant (logo y portada de la página de
// reservas). NO se guarda nada en el filesystem del contenedor: en Railway es
// efímero y se borraría en cada redeploy.

const log = moduleLogger('storage');

// Tipos MIME de imagen aceptados → extensión de archivo.
const ALLOWED_IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

let cachedClient: S3Client | null = null;

/** Estado de la config de storage: qué variables faltan (para diagnosticar). */
export function storageConfigStatus(): { configured: boolean; missing: string[] } {
  const s = config.storage;
  const checks: [string, unknown][] = [
    ['S3_ENDPOINT', s.endpoint],
    ['S3_BUCKET', s.bucket],
    ['S3_ACCESS_KEY_ID', s.accessKeyId],
    ['S3_SECRET_ACCESS_KEY', s.secretAccessKey],
    ['S3_PUBLIC_URL', s.publicUrl],
  ];
  const missing = checks.filter(([, v]) => !v).map(([k]) => k);
  return { configured: missing.length === 0, missing };
}

/** True si hay credenciales de storage configuradas (Railway Bucket / R2 / S3). */
export function isStorageConfigured(): boolean {
  return storageConfigStatus().configured;
}

function storageNotConfigured(): AppError {
  const { missing } = storageConfigStatus();
  return new AppError(
    503,
    'STORAGE_NOT_CONFIGURED',
    `El almacenamiento de imágenes no está configurado (faltan: ${missing.join(', ')})`,
  );
}

function getClient(): S3Client {
  const s = config.storage;
  if (!s.endpoint || !s.accessKeyId || !s.secretAccessKey) {
    throw storageNotConfigured();
  }
  if (!cachedClient) {
    cachedClient = new S3Client({
      region: s.region,
      endpoint: s.endpoint,
      // path-style para R2/MinIO; virtual-hosted (false) para Railway Buckets.
      forcePathStyle: s.forcePathStyle,
      credentials: { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey },
      // El AWS SDK v3 agrega por default un checksum CRC32 + streaming aws-chunked
      // en cada request; los stores S3-compatibles (Railway/Tigris, R2, MinIO) no
      // lo firman igual y devuelven SignatureDoesNotMatch. Volvemos al modo clásico.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }
  return cachedClient;
}

/**
 * Sube una imagen al object storage y devuelve su URL pública.
 * @param buffer    Contenido del archivo.
 * @param contentType MIME informado por el cliente (se valida contra la whitelist).
 * @param keyPrefix Prefijo lógico de la key, ej: `branding/{tenantId}`.
 */
export async function uploadImage(
  buffer: Buffer,
  contentType: string,
  keyPrefix: string,
): Promise<string> {
  if (!isStorageConfigured()) {
    throw storageNotConfigured();
  }
  const ext = ALLOWED_IMAGE_TYPES[contentType];
  if (!ext) {
    throw new AppError(400, 'INVALID_IMAGE_TYPE', 'Formato no soportado: usá JPG, PNG o WebP');
  }
  if (buffer.length === 0) {
    throw new AppError(400, 'EMPTY_IMAGE', 'El archivo está vacío');
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new AppError(413, 'IMAGE_TOO_LARGE', 'La imagen supera el máximo de 2 MB');
  }

  const key = `${keyPrefix}/${randomUUID()}.${ext}`;
  const bucket = config.storage.bucket as string;

  await getClient().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: buffer,
      ContentType: contentType,
      CacheControl: 'public, max-age=31536000, immutable',
    }),
  );

  const base = (config.storage.publicUrl as string).replace(/\/+$/, '');
  const url = `${base}/${key}`;
  log.info({ key, bytes: buffer.length }, 'image uploaded');
  return url;
}
