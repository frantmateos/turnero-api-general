import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import { toMoney } from '../../lib/money.js';
import type { TenantDb } from '../../db/index.js';
import * as repo from './repository.js';
import type { TemplateBase } from './repository.js';
import type { CreatePackageTemplateBody, UpdatePackageTemplateBody } from './schema.js';

export interface PackageTemplateFull {
  id: string;
  name: string;
  description: string | null;
  basePrice: string | null;
  isActive: boolean;
  createdAt: Date;
  totalSessions: number;
  treatments: { treatmentId: string; name: string; price: string; sessionsCount: number }[];
}

async function assemble(db: TenantDb, bases: TemplateBase[]): Promise<PackageTemplateFull[]> {
  if (bases.length === 0) return [];
  const composition = await repo.getComposition(db, bases.map((t) => t.id));
  return bases.map((t) => {
    const rows = composition.filter((c) => c.packageTemplateId === t.id);
    return {
      ...t,
      totalSessions: rows.reduce((sum, r) => sum + r.sessionsCount, 0),
      treatments: rows.map(({ treatmentId, name, price, sessionsCount }) => ({
        treatmentId,
        name,
        price,
        sessionsCount,
      })),
    };
  });
}

async function assembleOne(db: TenantDb, id: string): Promise<PackageTemplateFull | undefined> {
  const base = await repo.findBase(db, id);
  if (!base) return undefined;
  const [full] = await assemble(db, [base]);
  return full;
}

export async function list(db: TenantDb): Promise<PackageTemplateFull[]> {
  const bases = await repo.listBase(db);
  return assemble(db, bases);
}

export async function getOne(db: TenantDb, id: string): Promise<PackageTemplateFull | undefined> {
  return assembleOne(db, id);
}

async function validateTreatments(
  db: TenantDb,
  treatmentSessions: { treatmentId: string; sessionsCount: number }[],
): Promise<void> {
  const ids = [...new Set(treatmentSessions.map((ts) => ts.treatmentId))];
  if (ids.length !== treatmentSessions.length) {
    throw Errors.badRequest('Tratamiento repetido en el paquete', 'TREATMENT_DUPLICATED');
  }
  const activeCount = await repo.countActiveTreatments(db, ids);
  if (activeCount !== ids.length) {
    throw Errors.badRequest('Algún tratamiento no existe o está inactivo', 'TREATMENT_INVALID');
  }
}

function normalizeBasePrice(value: number | string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  return toMoney(value);
}

export async function create(
  db: TenantDb,
  data: Static<typeof CreatePackageTemplateBody>,
): Promise<PackageTemplateFull> {
  await validateTreatments(db, data.treatmentSessions);

  const created = await repo.create(db, {
    name: data.name.trim(),
    description: data.description ?? null,
    basePrice: normalizeBasePrice(data.basePrice) ?? null,
    isActive: true,
  });

  await repo.createTreatments(
    db,
    created.id,
    data.treatmentSessions.map((ts) => ({ treatmentId: ts.treatmentId, sessionsCount: ts.sessionsCount })),
  );

  const full = await assembleOne(db, created.id);
  return full!;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Static<typeof UpdatePackageTemplateBody>,
): Promise<PackageTemplateFull> {
  const existing = await repo.findRaw(db, id);
  if (!existing || existing.deletedAt) {
    throw Errors.notFound('Plantilla no encontrada', 'PACKAGE_TEMPLATE_NOT_FOUND');
  }

  if (data.treatmentSessions !== undefined) {
    await validateTreatments(db, data.treatmentSessions);
  }

  const updateData: Parameters<typeof repo.update>[2] = {};
  if (data.name !== undefined) updateData.name = data.name.trim();
  if (data.description !== undefined) updateData.description = data.description;
  if (data.basePrice !== undefined) updateData.basePrice = normalizeBasePrice(data.basePrice) ?? null;
  if (data.isActive !== undefined) updateData.isActive = data.isActive;

  if (Object.keys(updateData).length > 0) {
    await repo.update(db, id, updateData);
  }

  if (data.treatmentSessions !== undefined) {
    await repo.replaceTreatments(
      db,
      id,
      data.treatmentSessions.map((ts) => ({ treatmentId: ts.treatmentId, sessionsCount: ts.sessionsCount })),
    );
  }

  const full = await assembleOne(db, id);
  return full!;
}

export async function remove(db: TenantDb, id: string): Promise<void> {
  const existing = await repo.findRaw(db, id);
  if (!existing || existing.deletedAt) {
    throw Errors.notFound('Plantilla no encontrada', 'PACKAGE_TEMPLATE_NOT_FOUND');
  }
  await repo.softDelete(db, id);
}
