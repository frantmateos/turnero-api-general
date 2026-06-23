import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import { toMoney } from '../../lib/money.js';
import type { TenantDb } from '../../db/index.js';
import type { Package } from '../../db/tenant/schema.js';
import * as repo from './repository.js';
import type { PackageBase } from './repository.js';
import type { CreatePackageBody } from './schema.js';

export interface PackageFull extends PackageBase {
  remainingSessions: number;
  allowedTreatments: { id: string; name: string; price: string }[];
  treatmentUsage: { treatmentId: string; treatmentName: string; timesUsed: number }[];
}

async function assemble(db: TenantDb, bases: PackageBase[]): Promise<PackageFull[]> {
  const ids = bases.map((p) => p.id);
  const [allowed, usage] = await Promise.all([
    repo.getAllowedTreatments(db, ids),
    repo.getTreatmentUsage(db, ids),
  ]);

  return bases.map((p) => ({
    ...p,
    remainingSessions: Math.max(0, p.totalSessions - p.usedSessions),
    allowedTreatments: allowed
      .filter((t) => t.packageId === p.id)
      .map(({ id, name, price }) => ({ id, name, price })),
    treatmentUsage: usage
      .filter((u) => u.packageId === p.id)
      .map(({ treatmentId, treatmentName, timesUsed }) => ({
        treatmentId,
        treatmentName,
        timesUsed,
      })),
  }));
}

async function assembleOne(db: TenantDb, id: string): Promise<PackageFull | undefined> {
  const base = await repo.findBase(db, id);
  if (!base) return undefined;
  const [full] = await assemble(db, [base]);
  return full;
}

export async function listByClient(db: TenantDb, clientId: string): Promise<PackageFull[]> {
  const bases = await repo.listBaseByClient(db, clientId);
  return assemble(db, bases);
}

export async function listAvailable(db: TenantDb, clientId: string, treatmentId: string) {
  const rows = await repo.listAvailable(db, clientId, treatmentId);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    remainingSessions: r.remainingSessions,
    paymentMode: r.paymentMode,
    sessionPrice: r.paymentMode === 'full_payment' ? '0.00' : toMoney(r.treatmentPrice),
  }));
}

export async function create(db: TenantDb, data: Static<typeof CreatePackageBody>) {
  const clientOk = await repo.clientExists(db, data.clientId);
  if (!clientOk) throw Errors.notFound('Cliente no encontrado', 'CLIENT_NOT_FOUND');

  const treatmentIds = [...new Set(data.treatmentIds)];
  if (treatmentIds.length === 0) {
    throw Errors.badRequest('Elegí al menos un tratamiento', 'TREATMENTS_REQUIRED');
  }

  const activeCount = await repo.countActiveTreatments(db, treatmentIds);
  if (activeCount !== treatmentIds.length) {
    throw Errors.badRequest('Algún tratamiento no existe o está inactivo', 'TREATMENT_INVALID');
  }

  let name = data.name?.trim() ?? '';
  if (!name) {
    if (treatmentIds.length === 1) {
      const treatmentName = await repo.getTreatmentName(db, treatmentIds[0]!);
      name = `${treatmentName} x${data.totalSessions} sessions`;
    } else {
      throw Errors.badRequest(
        'Poné un nombre al paquete (combo de varios tratamientos)',
        'NAME_REQUIRED',
      );
    }
  }

  const totalPrice = toMoney(data.totalPrice);

  if (data.paymentMode === 'full_payment' && !data.paymentMethod) {
    throw Errors.badRequest(
      'Si el paquete está pagado, indicá el método de pago',
      'PAYMENT_METHOD_REQUIRED',
    );
  }

  const created = await repo.create(db, {
    clientId: data.clientId,
    name,
    totalSessions: data.totalSessions,
    totalPrice,
    paymentMode: data.paymentMode,
    notes: data.notes ?? null,
  });

  await repo.createPackageTreatments(db, created.id, treatmentIds);

  if (data.paymentMode === 'full_payment' && data.paymentMethod) {
    await repo.createPackagePayment(db, {
      packageId: created.id,
      amount: totalPrice,
      method: data.paymentMethod,
    });
  }

  const full = await assembleOne(db, created.id);
  return full!;
}

export async function use(
  db: TenantDb,
  packageId: string,
): Promise<{ pkg: Package; completed: boolean }> {
  const updated = await repo.consumeSession(db, packageId);
  if (updated) {
    return { pkg: updated, completed: !updated.active };
  }
  const existing = await repo.findRaw(db, packageId);
  if (!existing) throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
  throw Errors.conflict('El paquete no tiene sesiones disponibles', 'PACKAGE_EXHAUSTED');
}

export async function useWithDetails(db: TenantDb, packageId: string) {
  const { completed } = await use(db, packageId);
  const pkg = await assembleOne(db, packageId);
  return { package: pkg!, completed };
}

export async function release(db: TenantDb, packageId: string): Promise<void> {
  await repo.releaseSession(db, packageId);
}
