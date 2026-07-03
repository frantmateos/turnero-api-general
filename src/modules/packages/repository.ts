import { and, desc, eq, inArray, isNull, lt, ne, notInArray, sql } from 'drizzle-orm';
import { dayRange } from '../../lib/date-range.js';
import type { TenantDb, TenantDbOrTx } from '../../db/index.js';
import {
  clients,
  packagePayments,
  packageTreatments,
  packages,
  treatments,
  appointments,
  type Package,
  type PackageTreatment,
  type PackagePayment,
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
  purchaseDate: string;
  active: boolean;
  status: 'active' | 'completed' | 'cancelled';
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
  // totalAmountPaid se calcula en el service desde las filas de pagos ya
  // cargadas en assemble() — sin subquery correlacionada por fila.
  purchaseDate: packages.purchaseDate,
  active: packages.active,
  status: packages.status,
  notes: packages.notes,
};

export function listWithPendingBalance(db: TenantDb) {
  return db
    .select({
      id: packages.id,
      clientId: packages.clientId,
      name: packages.name,
      totalPrice: packages.totalPrice,
      status: packages.status,
      purchaseDate: packages.purchaseDate,
      clientFirstName: clients.firstName,
      clientLastName: clients.lastName,
      clientPhone: clients.phone,
      totalAmountPaid: sql<string>`coalesce(sum(${packagePayments.amount}), 0)::text`,
      amountPending: sql<string>`(${packages.totalPrice} - coalesce(sum(${packagePayments.amount}), 0))::text`,
    })
    .from(packages)
    .innerJoin(clients, eq(clients.id, packages.clientId))
    .leftJoin(packagePayments, eq(packagePayments.packageId, packages.id))
    .where(
      and(
        isNull(packages.deletedAt),
        ne(packages.status, 'cancelled'),
        // Piso de 12 meses + límite: sin esto agrega toda la historia de
        // paquetes×pagos del tenant en cada request.
        sql`${packages.purchaseDate} >= now() - interval '12 months'`,
      ),
    )
    .groupBy(
      packages.id, packages.clientId, packages.name, packages.totalPrice,
      packages.status, packages.purchaseDate, clients.firstName, clients.lastName, clients.phone,
    )
    .having(sql`${packages.totalPrice} > coalesce(sum(${packagePayments.amount}), 0)`)
    .orderBy(desc(sql`${packages.totalPrice} - coalesce(sum(${packagePayments.amount}), 0)`))
    .limit(100);
}

export function listBaseByClient(db: TenantDb, clientId: string): Promise<PackageBase[]> {
  return db
    .select(packageSelection)
    .from(packages)
    .where(and(eq(packages.clientId, clientId), isNull(packages.deletedAt)))
    .orderBy(desc(packages.active), desc(packages.purchaseDate));
}

export async function findBase(db: TenantDb, id: string): Promise<PackageBase | undefined> {
  const [row] = await db
    .select(packageSelection)
    .from(packages)
    .where(and(eq(packages.id, id), isNull(packages.deletedAt)))
    .limit(1);
  return row;
}

export interface AllowedTreatmentRow {
  packageId: string;
  packageTreatmentId: string;
  id: string;
  name: string;
  price: string;
  sessionsCount: number;
  sessionsUsed: number;
}

export function getAllowedTreatments(
  db: TenantDb,
  packageIds: string[],
): Promise<AllowedTreatmentRow[]> {
  if (packageIds.length === 0) return Promise.resolve([]);
  return db
    .select({
      packageId: packageTreatments.packageId,
      packageTreatmentId: packageTreatments.id,
      id: treatments.id,
      name: treatments.name,
      price: treatments.price,
      sessionsCount: packageTreatments.sessionsCount,
      sessionsUsed: packageTreatments.sessionsUsed,
    })
    .from(packageTreatments)
    .innerJoin(treatments, eq(treatments.id, packageTreatments.treatmentId))
    .where(inArray(packageTreatments.packageId, packageIds))
    .orderBy(treatments.name);
}

export async function findTreatmentRow(
  db: TenantDb,
  packageId: string,
  treatmentId: string,
): Promise<PackageTreatment | undefined> {
  const [row] = await db
    .select()
    .from(packageTreatments)
    .where(
      and(
        eq(packageTreatments.packageId, packageId),
        eq(packageTreatments.treatmentId, treatmentId),
      ),
    )
    .limit(1);
  return row;
}

export async function findTreatmentRowById(
  db: TenantDbOrTx,
  packageTreatmentId: string,
): Promise<PackageTreatment | undefined> {
  const [row] = await db
    .select()
    .from(packageTreatments)
    .where(eq(packageTreatments.id, packageTreatmentId))
    .limit(1);
  return row;
}

export interface AvailableForAppointmentRow {
  packageId: string;
  packageName: string;
  packageTreatmentId: string;
  treatmentName: string;
  sessionsUsed: number;
  sessionsAllocated: number;
  sessionsRemaining: number;
}

export function availableForAppointment(
  db: TenantDb,
  clientId: string,
  treatmentId: string,
): Promise<AvailableForAppointmentRow[]> {
  return db
    .select({
      packageId: packages.id,
      packageName: packages.name,
      packageTreatmentId: packageTreatments.id,
      treatmentName: treatments.name,
      sessionsUsed: packageTreatments.sessionsUsed,
      sessionsAllocated: packageTreatments.sessionsCount,
      sessionsRemaining: sql<number>`(${packageTreatments.sessionsCount} - ${packageTreatments.sessionsUsed})::int`,
    })
    .from(packages)
    .innerJoin(packageTreatments, eq(packageTreatments.packageId, packages.id))
    .innerJoin(treatments, eq(treatments.id, packageTreatments.treatmentId))
    .where(
      and(
        eq(packages.clientId, clientId),
        eq(packages.status, 'active'),
        isNull(packages.deletedAt),
        eq(packageTreatments.treatmentId, treatmentId),
        sql`${packageTreatments.sessionsUsed} < ${packageTreatments.sessionsCount}`,
      ),
    )
    .orderBy(desc(packages.purchaseDate));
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

export function listPayments(db: TenantDb, packageIds: string[]): Promise<PackagePayment[]> {
  if (packageIds.length === 0) return Promise.resolve([]);
  return db
    .select()
    .from(packagePayments)
    .where(inArray(packagePayments.packageId, packageIds))
    .orderBy(desc(packagePayments.date));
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
        isNull(packages.deletedAt),
      ),
    )
    .orderBy(desc(packages.purchaseDate));
}

export async function findRaw(db: TenantDbOrTx, id: string): Promise<Package | undefined> {
  const [row] = await db.select().from(packages).where(eq(packages.id, id)).limit(1);
  return row;
}

export async function findPayment(
  db: TenantDb,
  paymentId: string,
): Promise<PackagePayment | undefined> {
  const [row] = await db
    .select()
    .from(packagePayments)
    .where(eq(packagePayments.id, paymentId))
    .limit(1);
  return row;
}

export async function create(db: TenantDbOrTx, data: NewPackage): Promise<Package> {
  const [row] = await db.insert(packages).values(data).returning();
  return row!;
}

export async function createPackageTreatmentsWithCount(
  db: TenantDbOrTx,
  packageId: string,
  items: { treatmentId: string; sessionsCount: number }[],
): Promise<void> {
  await db
    .insert(packageTreatments)
    .values(items.map(({ treatmentId, sessionsCount }) => ({ packageId, treatmentId, sessionsCount })));
}

export async function createPackageTreatments(
  db: TenantDb,
  packageId: string,
  treatmentIds: string[],
): Promise<void> {
  await db
    .insert(packageTreatments)
    .values(treatmentIds.map((treatmentId) => ({ packageId, treatmentId, sessionsCount: 1 })));
}

export async function createPackagePayment(db: TenantDbOrTx, data: NewPackagePayment): Promise<PackagePayment> {
  const [row] = await db.insert(packagePayments).values(data).returning();
  return row!;
}

export async function deletePayment(db: TenantDb, paymentId: string): Promise<void> {
  await db.delete(packagePayments).where(eq(packagePayments.id, paymentId));
}

// Deletes a payment only if it falls within localDate's caja day. Returns true
// if a row was deleted.
export async function deletePaymentInDay(
  db: TenantDb,
  paymentId: string,
  localDate: string,
): Promise<boolean> {
  const deleted = await db
    .delete(packagePayments)
    .where(and(eq(packagePayments.id, paymentId), ...dayRange(packagePayments.date, localDate)))
    .returning({ id: packagePayments.id });
  return deleted.length > 0;
}

export async function clientExists(db: TenantDb, clientId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)))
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

export async function getTreatmentName(db: TenantDbOrTx, id: string): Promise<string | undefined> {
  const [row] = await db
    .select({ name: treatments.name })
    .from(treatments)
    .where(eq(treatments.id, id))
    .limit(1);
  return row?.name;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Partial<
    Pick<
      typeof packages.$inferInsert,
      'name' | 'totalSessions' | 'usedSessions' | 'totalPrice' | 'paymentMode' | 'notes' | 'active' | 'status'
    >
  >,
): Promise<Package | undefined> {
  const [row] = await db.update(packages).set(data).where(eq(packages.id, id)).returning();
  return row;
}

// Upsert the package composition without losing per-treatment progress:
// - existing treatments keep their sessionsUsed, only sessionsCount is updated
// - new treatments are inserted with sessionsUsed = 0
// - removed treatments are deleted only when safe (no consumed sessions and no
//   appointment referencing them), otherwise kept to preserve history / avoid FK breaks
export async function replacePackageTreatmentsWithCount(
  db: TenantDb,
  packageId: string,
  items: { treatmentId: string; sessionsCount: number }[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const keepIds = items.map((i) => i.treatmentId);
    const noLinkedAppointments = sql`NOT EXISTS (
      SELECT 1 FROM ${appointments}
      WHERE ${appointments.packageTreatmentId} = ${packageTreatments.id}
    )`;

    const removableConditions = [
      eq(packageTreatments.packageId, packageId),
      eq(packageTreatments.sessionsUsed, 0),
      noLinkedAppointments,
      ...(keepIds.length > 0 ? [notInArray(packageTreatments.treatmentId, keepIds)] : []),
    ];
    await tx.delete(packageTreatments).where(and(...removableConditions));

    for (const { treatmentId, sessionsCount } of items) {
      await tx
        .insert(packageTreatments)
        .values({ packageId, treatmentId, sessionsCount })
        .onConflictDoUpdate({
          target: [packageTreatments.packageId, packageTreatments.treatmentId],
          set: { sessionsCount },
        });
    }
  });
}

export async function replacePackageTreatments(
  db: TenantDb,
  packageId: string,
  treatmentIds: string[],
): Promise<void> {
  await db.delete(packageTreatments).where(eq(packageTreatments.packageId, packageId));
  if (treatmentIds.length > 0) {
    await db
      .insert(packageTreatments)
      .values(treatmentIds.map((treatmentId) => ({ packageId, treatmentId, sessionsCount: 1 })));
  }
}

export async function softDelete(db: TenantDb, id: string): Promise<void> {
  await db
    .update(packages)
    .set({ deletedAt: new Date(), status: 'cancelled', active: false })
    .where(eq(packages.id, id));
}

export async function remove(db: TenantDb, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(appointments)
      .set({ packageId: null, packageTreatmentId: null })
      .where(eq(appointments.packageId, id));
    await tx.delete(packagePayments).where(eq(packagePayments.packageId, id));
    await tx.delete(packages).where(eq(packages.id, id));
  });
}

// Increments sessionsUsed for a specific treatment row and recomputes the
// package-level usedSessions from the sum of all treatment rows.
export async function consumeSession(
  db: TenantDbOrTx,
  packageId: string,
  treatmentId: string,
): Promise<Package | undefined> {
  return db.transaction(async (tx) => {
    const consumed = await tx
      .update(packageTreatments)
      .set({ sessionsUsed: sql`${packageTreatments.sessionsUsed} + 1` })
      .where(
        and(
          eq(packageTreatments.packageId, packageId),
          eq(packageTreatments.treatmentId, treatmentId),
          sql`${packageTreatments.sessionsUsed} < ${packageTreatments.sessionsCount}`,
        ),
      )
      .returning({ id: packageTreatments.id });
    // No session available for this treatment: signal exhaustion to the caller
    // (use() turns this into PACKAGE_EXHAUSTED) instead of silently succeeding.
    if (consumed.length === 0) return undefined;
    const [row] = await tx
      .update(packages)
      .set({
        usedSessions: sql`(SELECT COALESCE(SUM(sessions_used), 0) FROM package_treatments WHERE package_id = ${packageId})::int`,
        active: sql`(SELECT COALESCE(SUM(sessions_used), 0) FROM package_treatments WHERE package_id = ${packageId}) < ${packages.totalSessions}`,
        status: sql`CASE WHEN (SELECT COALESCE(SUM(sessions_used), 0) FROM package_treatments WHERE package_id = ${packageId}) >= ${packages.totalSessions} THEN 'completed' ELSE 'active' END`,
      })
      .where(eq(packages.id, packageId))
      .returning();
    return row;
  });
}

// Decrements sessionsUsed for a specific treatment row and recomputes the
// package-level usedSessions. Reactivates the package if it was completed.
export async function releaseSession(
  db: TenantDbOrTx,
  packageId: string,
  treatmentId: string,
): Promise<Package | undefined> {
  return db.transaction(async (tx) => {
    await tx
      .update(packageTreatments)
      .set({ sessionsUsed: sql`GREATEST(0, ${packageTreatments.sessionsUsed} - 1)` })
      .where(
        and(
          eq(packageTreatments.packageId, packageId),
          eq(packageTreatments.treatmentId, treatmentId),
        ),
      );
    const [row] = await tx
      .update(packages)
      .set({
        usedSessions: sql`(SELECT COALESCE(SUM(sessions_used), 0) FROM package_treatments WHERE package_id = ${packageId})::int`,
        active: true,
        status: 'active',
      })
      .where(eq(packages.id, packageId))
      .returning();
    return row;
  });
}
