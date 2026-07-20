import { Errors } from '../../lib/errors.js';
import { uploadImage } from '../../lib/storage.js';
import type { TenantDb } from '../../db/index.js';
import type { GalleryImage } from '../../db/tenant/schema.js';
import * as repo from './repository.js';

const NOT_FOUND = () => Errors.notFound('Imagen no encontrada', 'GALLERY_IMAGE_NOT_FOUND');

export function list(db: TenantDb): Promise<GalleryImage[]> {
  return repo.listAll(db);
}

export function listPublic(db: TenantDb): Promise<GalleryImage[]> {
  return repo.listAll(db);
}

// Subir una imagen = crear la fila de galería.
export async function createFromUpload(
  db: TenantDb,
  tenantId: string,
  buffer: Buffer,
  contentType: string,
): Promise<GalleryImage> {
  const url = await uploadImage(buffer, contentType, `gallery/${tenantId}`);
  return repo.create(db, url);
}

export async function updateCaption(
  db: TenantDb,
  id: string,
  caption: string | null,
): Promise<GalleryImage> {
  const row = await repo.updateCaption(db, id, caption);
  if (!row) throw NOT_FOUND();
  return row;
}

export async function remove(db: TenantDb, id: string): Promise<void> {
  const row = await repo.remove(db, id);
  if (!row) throw NOT_FOUND();
}

export function reorder(db: TenantDb, ids: string[]): Promise<void> {
  return repo.reorder(db, ids);
}
