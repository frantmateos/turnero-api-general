import { asc, eq } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import { galleryImages, type GalleryImage } from '../../db/tenant/schema.js';

const ordered = [asc(galleryImages.sortOrder), asc(galleryImages.createdAt)] as const;

export function listAll(db: TenantDb): Promise<GalleryImage[]> {
  return db.select().from(galleryImages).orderBy(...ordered);
}

export async function create(db: TenantDb, imageUrl: string): Promise<GalleryImage> {
  const [row] = await db.insert(galleryImages).values({ imageUrl }).returning();
  return row!;
}

export async function updateCaption(
  db: TenantDb,
  id: string,
  caption: string | null,
): Promise<GalleryImage | undefined> {
  const [row] = await db
    .update(galleryImages)
    .set({ caption })
    .where(eq(galleryImages.id, id))
    .returning();
  return row;
}

export async function remove(db: TenantDb, id: string): Promise<GalleryImage | undefined> {
  const [row] = await db.delete(galleryImages).where(eq(galleryImages.id, id)).returning();
  return row;
}

export async function reorder(db: TenantDb, ids: string[]): Promise<void> {
  await db.transaction(async (tx) => {
    await Promise.all(
      ids.map((id, index) =>
        tx.update(galleryImages).set({ sortOrder: index }).where(eq(galleryImages.id, id)),
      ),
    );
  });
}
