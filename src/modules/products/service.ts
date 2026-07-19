import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import { toMoney } from '../../lib/money.js';
import { uploadImage } from '../../lib/storage.js';
import type { TenantDb } from '../../db/index.js';
import type { Product } from '../../db/tenant/schema.js';
import * as repo from './repository.js';
import type { CreateProductBody, UpdateProductBody } from './schema.js';

type ProductOut = Product & { lowStock: boolean };

function withFlag(p: Product): ProductOut {
  return { ...p, lowStock: p.trackStock && p.stock < p.minStock };
}

export async function list(db: TenantDb): Promise<ProductOut[]> {
  const rows = await repo.listActive(db);
  return rows.map(withFlag);
}

export async function create(
  db: TenantDb,
  data: Static<typeof CreateProductBody>,
): Promise<ProductOut> {
  const row = await repo.create(db, { ...data, price: toMoney(data.price) });
  return withFlag(row);
}

export async function update(
  db: TenantDb,
  id: string,
  data: Static<typeof UpdateProductBody>,
): Promise<ProductOut> {
  const { price, ...rest } = data;
  const row = await repo.update(db, id, {
    ...rest,
    ...(price !== undefined ? { price: toMoney(price) } : {}),
  });
  if (!row) throw Errors.notFound('Producto no encontrado', 'PRODUCT_NOT_FOUND');
  return withFlag(row);
}

export async function remove(db: TenantDb, id: string): Promise<ProductOut> {
  const row = await repo.softDelete(db, id);
  if (!row) throw Errors.notFound('Producto no encontrado', 'PRODUCT_NOT_FOUND');
  return withFlag(row);
}

// Sube la imagen de vitrina del producto al object storage y persiste su URL.
export async function uploadProductImage(
  db: TenantDb,
  tenantId: string,
  id: string,
  buffer: Buffer,
  contentType: string,
): Promise<{ url: string }> {
  const existing = await repo.findById(db, id);
  if (!existing) throw Errors.notFound('Producto no encontrado', 'PRODUCT_NOT_FOUND');
  const url = await uploadImage(buffer, contentType, `products/${tenantId}`);
  await repo.update(db, id, { imageUrl: url });
  return { url };
}
