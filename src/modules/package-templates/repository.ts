import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import {
  packageTemplateTreatments,
  packageTemplates,
  treatments,
  type PackageTemplate,
} from '../../db/tenant/schema.js';

type NewPackageTemplate = typeof packageTemplates.$inferInsert;

export interface TemplateBase {
  id: string;
  name: string;
  description: string | null;
  basePrice: string | null;
  isActive: boolean;
  createdAt: Date;
}

const templateSelection = {
  id: packageTemplates.id,
  name: packageTemplates.name,
  description: packageTemplates.description,
  basePrice: packageTemplates.basePrice,
  isActive: packageTemplates.isActive,
  createdAt: packageTemplates.createdAt,
};

export function listBase(db: TenantDb): Promise<TemplateBase[]> {
  return db
    .select(templateSelection)
    .from(packageTemplates)
    .where(isNull(packageTemplates.deletedAt))
    .orderBy(asc(packageTemplates.name));
}

export async function findBase(db: TenantDb, id: string): Promise<TemplateBase | undefined> {
  const [row] = await db
    .select(templateSelection)
    .from(packageTemplates)
    .where(and(eq(packageTemplates.id, id), isNull(packageTemplates.deletedAt)))
    .limit(1);
  return row;
}

export async function findRaw(db: TenantDb, id: string): Promise<PackageTemplate | undefined> {
  const [row] = await db
    .select()
    .from(packageTemplates)
    .where(eq(packageTemplates.id, id))
    .limit(1);
  return row;
}

export interface TemplateTreatmentRow {
  packageTemplateId: string;
  treatmentId: string;
  name: string;
  price: string;
  sessionsCount: number;
}

export function getComposition(
  db: TenantDb,
  templateIds: string[],
): Promise<TemplateTreatmentRow[]> {
  if (templateIds.length === 0) return Promise.resolve([]);
  return db
    .select({
      packageTemplateId: packageTemplateTreatments.packageTemplateId,
      treatmentId: packageTemplateTreatments.treatmentId,
      name: treatments.name,
      price: treatments.price,
      sessionsCount: packageTemplateTreatments.sessionsCount,
    })
    .from(packageTemplateTreatments)
    .innerJoin(treatments, eq(treatments.id, packageTemplateTreatments.treatmentId))
    .where(inArray(packageTemplateTreatments.packageTemplateId, templateIds))
    .orderBy(asc(treatments.name));
}

export async function create(db: TenantDb, data: NewPackageTemplate): Promise<PackageTemplate> {
  const [row] = await db.insert(packageTemplates).values(data).returning();
  return row!;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Partial<Pick<NewPackageTemplate, 'name' | 'description' | 'basePrice' | 'isActive'>>,
): Promise<void> {
  await db.update(packageTemplates).set(data).where(eq(packageTemplates.id, id));
}

export async function softDelete(db: TenantDb, id: string): Promise<void> {
  await db
    .update(packageTemplates)
    .set({ deletedAt: new Date(), isActive: false })
    .where(eq(packageTemplates.id, id));
}

export async function createTreatments(
  db: TenantDb,
  templateId: string,
  items: { treatmentId: string; sessionsCount: number }[],
): Promise<void> {
  if (items.length === 0) return;
  await db
    .insert(packageTemplateTreatments)
    .values(items.map(({ treatmentId, sessionsCount }) => ({
      packageTemplateId: templateId,
      treatmentId,
      sessionsCount,
    })));
}

// Upsert composition: update sessionsCount for kept treatments, insert new ones,
// delete the ones no longer present. Cheaper and safer than blind delete+insert.
export async function replaceTreatments(
  db: TenantDb,
  templateId: string,
  items: { treatmentId: string; sessionsCount: number }[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const keepIds = items.map((i) => i.treatmentId);
    if (keepIds.length > 0) {
      await tx
        .delete(packageTemplateTreatments)
        .where(
          and(
            eq(packageTemplateTreatments.packageTemplateId, templateId),
            notInArray(packageTemplateTreatments.treatmentId, keepIds),
          ),
        );
    } else {
      await tx
        .delete(packageTemplateTreatments)
        .where(eq(packageTemplateTreatments.packageTemplateId, templateId));
    }

    for (const { treatmentId, sessionsCount } of items) {
      await tx
        .insert(packageTemplateTreatments)
        .values({ packageTemplateId: templateId, treatmentId, sessionsCount })
        .onConflictDoUpdate({
          target: [
            packageTemplateTreatments.packageTemplateId,
            packageTemplateTreatments.treatmentId,
          ],
          set: { sessionsCount },
        });
    }
  });
}

export async function countActiveTreatments(db: TenantDb, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(treatments)
    .where(and(inArray(treatments.id, ids), eq(treatments.active, true)));
  return row?.n ?? 0;
}
