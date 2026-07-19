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

/** True si hay credenciales de storage configuradas (Railway Bucket / R2 / S3). */
export function isStorageConfigured(): boolean {
  const s = config.storage;
  return Boolean(s.endpoint && s.bucket && s.accessKeyId && s.secretAccessKey && s.publicUrl);
}

function getClient(): S3Client {
  const s = config.storage;
  if (!s.endpoint || !s.accessKeyId || !s.secretAccessKey) {
    throw new AppError(503, 'STORAGE_NOT_CONFIGURED', 'El almacenamiento de imágenes no está configurado');
  }
  if (!cachedClient) {
    cachedClient = new S3Client({
      region: s.region,
      endpoint: s.endpoint,
      // path-style para R2/MinIO; virtual-hosted (false) para Railway Buckets.
      forcePathStyle: s.forcePathStyle,
      credentials: { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey },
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
    throw new AppError(503, 'STORAGE_NOT_CONFIGURED', 'El almacenamiento de imágenes no está configurado');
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
