import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import {
  clients,
  packagePayments,
  packageTreatments,
  packages,
  treatments,
  appointments,
  type Package,
} from '../../db/tenant/schema.js';

type NewPackage = typeof packages.$inferInsert;
type NewPackagePayment = typeof packagePayments.$inferInsert;

export interface PackageBase {
  id: string;
  clientId: string;
  name: string;
  totalSessions: number;
  usedSessions: number;
  totalPrice: string;
  paymentMode: 'full_payment' | 'per_session';
  totalAmountPaid: string;
  purchaseDate: string;
  active: boolean;
  notes: string | null;
}

const packageSelection = {
  id: packages.id,
  clientId: packages.clientId,
  name: packages.name,
  totalSessions: packages.totalSessions,
  usedSessions: packages.usedSessions,
  totalPrice: packages.totalPrice,
  paymentMode: packages.paymentMode,
  totalAmountPaid: sql<string>`coalesce((
    select sum(${packagePayments.amount}) from ${packagePayments}
    where ${packagePayments.packageId} = ${packages.id}
  ), 0)`,
  purchaseDate: packages.purchaseDate,
  active: packages.active,
  notes: packages.notes,
};

export function listBaseByClient(db: TenantDb, clientId: string): Promise<PackageBase[]> {
  return db
    .select(packageSelection)
    .from(packages)
    .where(eq(packages.clientId, clientId))
    .orderBy(desc(packages.active), desc(packages.purchaseDate));
}

export async function findBase(db: TenantDb, id: string): Promise<PackageBase | undefined> {
  const [row] = await db
    .select(packageSelection)
    .from(packages)
    .where(eq(packages.id, id))
    .limit(1);
  return row;
}

export interface AllowedTreatmentRow {
  packageId: string;
  id: string;
  name: string;
  price: string;
}

export function getAllowedTreatments(
  db: TenantDb,
  packageIds: string[],
): Promise<AllowedTreatmentRow[]> {
  if (packageIds.length === 0) return Promise.resolve([]);
  return db
    .select({
      packageId: packageTreatments.packageId,
      id: treatments.id,
      name: treatments.name,
      price: treatments.price,
    })
    .from(packageTreatments)
    .innerJoin(treatments, eq(treatments.id, packageTreatments.treatmentId))
    .where(inArray(packageTreatments.packageId, packageIds))
    .orderBy(treatments.name);
}

export interface UsageRow {
  packageId: string | null;
  treatmentId: string;
  treatmentName: string;
  timesUsed: number;
}

export function getTreatmentUsage(db: TenantDb, packageIds: string[]): Promise<UsageRow[]> {
  if (packageIds.length === 0) return Promise.resolve([]);
  return db
    .select({
      packageId: appointments.packageId,
      treatmentId: appointments.treatmentId,
      treatmentName: treatments.name,
      timesUsed: sql<number>`count(*)::int`,
    })
    .from(appointments)
    .innerJoin(treatments, eq(treatments.id, appointments.treatmentId))
    .where(and(inArray(appointments.packageId, packageIds), eq(appointments.attendance, 'present')))
    .groupBy(appointments.packageId, appointments.treatmentId, treatments.name);
}

export interface AvailablePackageRow {
  id: string;
  name: string;
  remainingSessions: number;
  paymentMode: 'full_payment' | 'per_session';
  treatmentPrice: string;
}

export function listAvailable(
  db: TenantDb,
  clientId: string,
  treatmentId: string,
): Promise<AvailablePackageRow[]> {
  return db
    .select({
      id: packages.id,
      name: packages.name,
      remainingSessions: sql<number>`(${packages.totalSessions} - ${packages.usedSessions})::int`,
      paymentMode: packages.paymentMode,
      treatmentPrice: treatments.price,
    })
    .from(packages)
    .innerJoin(packageTreatments, eq(packageTreatments.packageId, packages.id))
    .innerJoin(treatments, eq(treatments.id, packageTreatments.treatmentId))
    .where(
      and(
        eq(packages.clientId, clientId),
        eq(packages.active, true),
        eq(packageTreatments.treatmentId, treatmentId),
        lt(packages.usedSessions, packages.totalSessions),
      ),
    )
    .orderBy(desc(packages.purchaseDate));
}

export async function findRaw(db: TenantDb, id: string): Promise<Package | undefined> {
  const [row] = await db.select().from(packages).where(eq(packages.id, id)).limit(1);
  return row;
}

export async function create(db: TenantDb, data: NewPackage): Promise<Package> {
  const [row] = await db.insert(packages).values(data).returning();
  return row!;
}

export async function createPackageTreatments(
  db: TenantDb,
  packageId: string,
  treatmentIds: string[],
): Promise<void> {
  await db
    .insert(packageTreatments)
    .values(treatmentIds.map((treatmentId) => ({ packageId, treatmentId })));
}

export async function createPackagePayment(db: TenantDb, data: NewPackagePayment): Promise<void> {
  await db.insert(packagePayments).values(data);
}

export async function clientExists(db: TenantDb, clientId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  return Boolean(row);
}

export async function countActiveTreatments(db: TenantDb, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(treatments)
    .where(and(inArray(treatments.id, ids), eq(treatments.active, true)));
  return row?.n ?? 0;
}

export async function getTreatmentName(db: TenantDb, id: string): Promise<string | undefined> {
  const [row] = await db
    .select({ name: treatments.name })
    .from(treatments)
    .where(eq(treatments.id, id))
    .limit(1);
  return row?.name;
}

export async function consumeSession(db: TenantDb, id: string): Promise<Package | undefined> {
  const [row] = await db
    .update(packages)
    .set({
      usedSessions: sql`${packages.usedSessions} + 1`,
      active: sql`(${packages.usedSessions} + 1) < ${packages.totalSessions}`,
    })
    .where(
      and(
        eq(packages.id, id),
        eq(packages.active, true),
        lt(packages.usedSessions, packages.totalSessions),
      ),
    )
    .returning();
  return row;
}

export async function releaseSession(db: TenantDb, id: string): Promise<Package | undefined> {
  const [row] = await db
    .update(packages)
    .set({
      usedSessions: sql`${packages.usedSessions} - 1`,
      active: true,
    })
    .where(and(eq(packages.id, id), sql`${packages.usedSessions} > 0`))
    .returning();
  return row;
}
