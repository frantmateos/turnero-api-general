import type { FastifyBaseLogger } from 'fastify';
import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import { toMoney } from '../../lib/money.js';
import type { TenantDb, TenantDbOrTx } from '../../db/index.js';
import {
  appointments,
  packages,
  packagePayments,
  packageTreatments,
  treatments,
  type Package,
  type PackagePayment,
} from '../../db/tenant/schema.js';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { ensureCashRegisterOpenToday } from '../cash-register/service.js';
import * as repo from './repository.js';
import type { PackageBase } from './repository.js';
import type { CreatePackageBody, UpdatePackageBody, RegisterPaymentBody } from './schema.js';

export interface PackageFull extends PackageBase {
  totalAmountPaid: string;
  remainingSessions: number;
  amountPending: string;
  isPaid: boolean;
  allowedTreatments: {
    id: string;
    packageTreatmentId: string;
    name: string;
    price: string;
    sessionsCount: number;
    sessionsUsed: number;
  }[];
  treatmentUsage: { treatmentId: string; treatmentName: string; timesUsed: number; sessionsCount: number }[];
  payments: PackagePayment[];
}

async function assemble(db: TenantDb, bases: PackageBase[]): Promise<PackageFull[]> {
  if (bases.length === 0) return [];
  const ids = bases.map((p) => p.id);
  const [allowed, usage, payments] = await Promise.all([
    repo.getAllowedTreatments(db, ids),
    repo.getTreatmentUsage(db, ids),
    repo.listPayments(db, ids),
  ]);

  return bases.map((p) => {
    const pkgPayments = payments.filter((pay) => pay.packageId === p.id);
    // totalAmountPaid sale de las filas de pagos ya cargadas en el Promise.all.
    const totalAmountPaidNum = pkgPayments.reduce(
      (sum, pay) => sum + parseFloat(pay.amount as string),
      0,
    );
    const totalAmountPaid = totalAmountPaidNum.toFixed(2);
    const amountPending = Math.max(
      0,
      parseFloat(p.totalPrice) - totalAmountPaidNum,
    ).toFixed(2);

    const allowedForPackage = allowed.filter((t) => t.packageId === p.id);

    return {
      ...p,
      totalAmountPaid,
      remainingSessions: Math.max(0, p.totalSessions - p.usedSessions),
      amountPending,
      isPaid: parseFloat(amountPending) <= 0,
      allowedTreatments: allowedForPackage.map(({ id, packageTreatmentId, name, price, sessionsCount, sessionsUsed }) => ({
        id,
        packageTreatmentId,
        name,
        price,
        sessionsCount,
        sessionsUsed,
      })),
      treatmentUsage: usage
        .filter((u) => u.packageId === p.id)
        .map(({ treatmentId, treatmentName, timesUsed }) => {
          const allowedEntry = allowedForPackage.find((t) => t.id === treatmentId);
          return {
            treatmentId,
            treatmentName,
            timesUsed,
            sessionsCount: allowedEntry?.sessionsCount ?? 1,
          };
        }),
      payments: pkgPayments,
    };
  });
}

async function assembleOne(db: TenantDb, id: string): Promise<PackageFull | undefined> {
  const base = await repo.findBase(db, id);
  if (!base) return undefined;
  const [full] = await assemble(db, [base]);
  return full;
}

export async function getOne(db: TenantDb, id: string): Promise<PackageFull | undefined> {
  return assembleOne(db, id);
}

export async function listPendingBalance(db: TenantDb) {
  const rows = await repo.listWithPendingBalance(db);
  return rows.map((r) => ({
    ...r,
    totalPrice: r.totalPrice as string,
    totalAmountPaid: r.totalAmountPaid,
    amountPending: r.amountPending,
  }));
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

export async function create(
  db: TenantDb,
  data: Static<typeof CreatePackageBody>,
  log: FastifyBaseLogger,
  userId?: string,
) {
  const clientOk = await repo.clientExists(db, data.clientId);
  if (!clientOk) throw Errors.notFound('Cliente no encontrado', 'CLIENT_NOT_FOUND');

  // Support treatmentSessions (new) or treatmentIds (legacy)
  let treatmentItems: { treatmentId: string; sessionsCount: number }[];
  // When per-treatment sessions are provided, the package total is the sum of them.
  // The legacy treatmentIds path still requires an explicit totalSessions.
  let totalSessions: number;

  if (data.treatmentSessions && data.treatmentSessions.length > 0) {
    treatmentItems = data.treatmentSessions.map((ts) => ({
      treatmentId: ts.treatmentId,
      sessionsCount: ts.sessionsCount,
    }));
    totalSessions = treatmentItems.reduce((sum, t) => sum + t.sessionsCount, 0);
  } else if (data.treatmentIds && data.treatmentIds.length > 0) {
    treatmentItems = [...new Set(data.treatmentIds)].map((id) => ({
      treatmentId: id,
      sessionsCount: 1,
    }));
    if (data.totalSessions === undefined) {
      throw Errors.badRequest('Indicá el total de sesiones', 'TOTAL_SESSIONS_REQUIRED');
    }
    totalSessions = data.totalSessions;
  } else {
    throw Errors.badRequest('Elegí al menos un tratamiento', 'TREATMENTS_REQUIRED');
  }

  const treatmentIds = [...new Set(treatmentItems.map((t) => t.treatmentId))];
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

  const initialUsedSessions = data.initialUsedSessions ?? 0;
  if (initialUsedSessions > totalSessions) {
    throw Errors.badRequest(
      'Las sesiones ya usadas no pueden superar el total de sesiones',
      'INITIAL_SESSIONS_EXCEED_TOTAL',
    );
  }

  const isCompleted = initialUsedSessions >= totalSessions;
  // Una sola transacción: un paquete sin tratamientos (o full_payment sin su
  // pago) por un crash a mitad de camino corrompería datos.
  const created = await db.transaction(async (tx) => {
    const pkg = await repo.create(tx, {
      clientId: data.clientId,
      name,
      totalSessions,
      usedSessions: initialUsedSessions,
      active: !isCompleted,
      status: isCompleted ? 'completed' : 'active',
      totalPrice,
      paymentMode: data.paymentMode,
      notes: data.notes ?? null,
    });

    await repo.createPackageTreatmentsWithCount(tx, pkg.id, treatmentItems);

    if (data.paymentMode === 'full_payment' && data.paymentMethod) {
      await repo.createPackagePayment(tx, {
        packageId: pkg.id,
        amount: totalPrice,
        method: data.paymentMethod,
        registeredBy: userId ?? null,
      });
    }
    return pkg;
  });

  log.info(
    {
      packageId: created.id,
      clientId: data.clientId,
      totalSessions,
      paymentMode: data.paymentMode,
    },
    'Paquete creado',
  );

  const full = await assembleOne(db, created.id);
  return full!;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Static<typeof UpdatePackageBody>,
): Promise<PackageFull> {
  const existing = await repo.findRaw(db, id);
  if (!existing || existing.deletedAt) {
    throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
  }

  const treatmentSessions =
    data.treatmentSessions ??
    (data.treatmentIds ? data.treatmentIds.map((id) => ({ treatmentId: id, sessionsCount: 1 })) : undefined);

  // When the composition changes, the package total follows the sum of per-treatment counts.
  const derivedTotalSessions = treatmentSessions
    ? treatmentSessions.reduce((sum, ts) => sum + ts.sessionsCount, 0)
    : undefined;

  const finalTotalSessions = derivedTotalSessions ?? data.totalSessions ?? existing.totalSessions;
  const finalUsedSessions = data.usedSessions ?? existing.usedSessions;

  if (finalUsedSessions > finalTotalSessions) {
    throw Errors.badRequest(
      `Las sesiones usadas (${finalUsedSessions}) no pueden superar el total (${finalTotalSessions})`,
      'USED_SESSIONS_EXCEED_TOTAL',
    );
  }

  const totalSessionsChanged = derivedTotalSessions !== undefined || data.totalSessions !== undefined;
  const isCompleted = finalUsedSessions >= finalTotalSessions;
  const updateData: Parameters<typeof repo.update>[2] = {};
  if (data.name !== undefined) updateData.name = data.name.trim() || existing.name;
  if (totalSessionsChanged) updateData.totalSessions = finalTotalSessions;
  if (data.usedSessions !== undefined) updateData.usedSessions = data.usedSessions;
  if (totalSessionsChanged || data.usedSessions !== undefined) {
    updateData.active = !isCompleted;
    updateData.status = isCompleted ? 'completed' : 'active';
  }
  if (data.totalPrice !== undefined) updateData.totalPrice = toMoney(data.totalPrice);
  if (data.paymentMode !== undefined) updateData.paymentMode = data.paymentMode;
  if (data.notes !== undefined) updateData.notes = data.notes;

  if (treatmentSessions !== undefined) {
    const ids = [...new Set(treatmentSessions.map((ts) => ts.treatmentId))];
    const activeCount = await repo.countActiveTreatments(db, ids);
    if (activeCount !== ids.length) {
      throw Errors.badRequest('Algún tratamiento no existe o está inactivo', 'TREATMENT_INVALID');
    }
    await repo.replacePackageTreatmentsWithCount(db, id, treatmentSessions);
  }

  if (Object.keys(updateData).length > 0) {
    await repo.update(db, id, updateData);
  }

  const full = await assembleOne(db, id);
  return full!;
}

export async function registerPayment(
  db: TenantDb,
  packageId: string,
  data: Static<typeof RegisterPaymentBody>,
  localDate: string,
  log: FastifyBaseLogger,
  userId?: string,
): Promise<PackageFull> {
  const existing = await repo.findRaw(db, packageId);
  if (!existing || existing.deletedAt) {
    throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
  }
  if (existing.status === 'cancelled') {
    throw Errors.conflict('No se puede registrar un pago en un paquete cancelado', 'PACKAGE_CANCELLED');
  }

  await ensureCashRegisterOpenToday(db, localDate);

  await repo.createPackagePayment(db, {
    packageId,
    amount: toMoney(data.amount),
    method: data.method,
    notes: data.notes ?? null,
    registeredBy: userId ?? null,
  });
  log.info(
    { packageId, amount: Number(data.amount), method: data.method },
    'Pago de paquete registrado',
  );

  const full = await assembleOne(db, packageId);
  return full!;
}

export async function deletePayment(
  db: TenantDb,
  paymentId: string,
  role: string,
  localDate: string,
  log: FastifyBaseLogger,
  expectedPackageId?: string,
): Promise<PackageFull> {
  if (role !== 'owner' && role !== 'admin') {
    throw Errors.forbidden('Solo owner o admin pueden eliminar pagos', 'INSUFFICIENT_ROLE');
  }

  const [, payment] = await Promise.all([
    ensureCashRegisterOpenToday(db, localDate),
    repo.findPayment(db, paymentId),
  ]);
  if (!payment || (expectedPackageId && payment.packageId !== expectedPackageId)) {
    throw Errors.notFound('Pago no encontrado', 'PAYMENT_NOT_FOUND');
  }

  const pkg = await repo.findRaw(db, payment.packageId);
  if (!pkg || pkg.deletedAt) {
    throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
  }

  const deleted = await repo.deletePaymentInDay(db, paymentId, localDate);
  if (!deleted) {
    throw Errors.conflict('El pago no pertenece a la caja de hoy', 'CASH_REGISTER_NOT_OPEN');
  }
  log.info({ packageId: payment.packageId, paymentId, amount: Number(payment.amount) }, 'Pago de paquete eliminado');

  const full = await assembleOne(db, payment.packageId);
  return full!;
}

export async function cancelPackage(
  db: TenantDb,
  id: string,
  log: FastifyBaseLogger,
): Promise<PackageFull> {
  const existing = await repo.findRaw(db, id);
  if (!existing || existing.deletedAt) {
    throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
  }
  if (existing.status === 'cancelled') {
    throw Errors.conflict('El paquete ya está cancelado', 'PACKAGE_ALREADY_CANCELLED');
  }

  await repo.update(db, id, { status: 'cancelled', active: false });
  log.info({ packageId: id }, 'Paquete cancelado');
  const full = await assembleOne(db, id);
  return full!;
}

export async function remove(db: TenantDb, id: string): Promise<void> {
  const existing = await repo.findRaw(db, id);
  if (!existing) throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
  await repo.softDelete(db, id);
}

export async function getAvailableForAppointment(
  db: TenantDb,
  clientId: string,
  treatmentId: string,
) {
  const rows = await repo.availableForAppointment(db, clientId, treatmentId);
  return rows.map((r) => ({
    ...r,
    isLastSession: r.sessionsRemaining === 1,
    isAlmostDone: r.sessionsRemaining === 2,
  }));
}

export async function linkAppointmentToPackage(
  db: TenantDb,
  appointmentId: string,
  packageId: string,
  packageTreatmentId: string,
): Promise<{ alerts: string[]; packageCompleted: boolean }> {
  // Una sola transacción (como changeAppointmentPackage): release + consume +
  // update del turno son atómicos; un crash intermedio no corrompe contadores.
  return db.transaction(async (tx) => {
    const [pkg, treatmentRow] = await Promise.all([
      repo.findRaw(tx, packageId),
      repo.findTreatmentRowById(tx, packageTreatmentId),
    ]);
    if (!pkg || pkg.deletedAt) throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
    if (pkg.status === 'cancelled') throw Errors.conflict('El paquete está cancelado', 'PACKAGE_CANCELLED');
    if (!treatmentRow) throw Errors.notFound('Tratamiento del paquete no encontrado', 'PACKAGE_TREATMENT_NOT_FOUND');
    if (treatmentRow.packageId !== packageId) throw Errors.badRequest('El tratamiento no pertenece a este paquete', 'PACKAGE_TREATMENT_MISMATCH');

    const [appointment] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId)).limit(1);
    if (!appointment) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');
    if (appointment.treatmentId !== treatmentRow.treatmentId) {
      throw Errors.badRequest(
        'El tratamiento del turno no coincide con el del paquete',
        'TREATMENT_MISMATCH',
      );
    }
    // La sesión se descuenta con la asistencia, no al vincular: si el turno aún
    // no fue (expected/absent) solo se asocia; se consume recién al marcar
    // presente (updateAttendance). Un turno YA presente sí descuenta al vincular.
    const willConsume = appointment.attendance === 'present';
    const alerts: string[] = [];
    let pkgCompleted = false;

    if (willConsume) {
      if (treatmentRow.sessionsUsed >= treatmentRow.sessionsCount) {
        throw Errors.conflict('Este tratamiento no tiene sesiones disponibles en el paquete', 'PACKAGE_TREATMENT_EXHAUSTED');
      }
      // Re-vincular desde otro paquete: devolver la sesión del anterior (que se
      // había consumido porque el turno está presente).
      if (appointment.packageId && appointment.packageTreatmentId) {
        const oldTreatmentRow = await repo.findTreatmentRowById(tx, appointment.packageTreatmentId);
        if (oldTreatmentRow) {
          await repo.releaseSession(tx, appointment.packageId, oldTreatmentRow.treatmentId);
        }
      }

      const updatedPkg = await repo.consumeSession(tx, packageId, treatmentRow.treatmentId);
      if (!updatedPkg) {
        // Carrera: otro request consumió la última sesión entre la validación y
        // el consume. El rollback devuelve también la sesión liberada arriba.
        throw Errors.conflict('Este tratamiento no tiene sesiones disponibles en el paquete', 'PACKAGE_TREATMENT_EXHAUSTED');
      }

      const sessionsRemaining = treatmentRow.sessionsCount - treatmentRow.sessionsUsed - 1;
      pkgCompleted = !updatedPkg.active;
      if (pkgCompleted) {
        alerts.push('¡Paquete completado! Se usaron todas las sesiones.');
      } else if (sessionsRemaining === 0) {
        alerts.push(`Última sesión de ${await repo.getTreatmentName(tx, treatmentRow.treatmentId) ?? 'tratamiento'} del paquete`);
      } else if (sessionsRemaining === 1) {
        alerts.push(`Próxima sesión será la última de ${await repo.getTreatmentName(tx, treatmentRow.treatmentId) ?? 'tratamiento'}`);
      }
    }

    await tx
      .update(appointments)
      .set({ packageId, packageTreatmentId })
      .where(eq(appointments.id, appointmentId));

    return { alerts, packageCompleted: pkgCompleted };
  });
}

export async function unlinkAppointmentFromPackage(db: TenantDb, appointmentId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [appointment] = await tx
      .select()
      .from(appointments)
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!appointment) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');
    if (!appointment.packageId) return;

    // Solo devolvemos la sesión si estaba consumida (turno presente). Un turno
    // futuro asociado no consumió nada, así que desvincular solo lo desasocia.
    if (appointment.attendance === 'present' && appointment.packageTreatmentId) {
      const treatmentRow = await repo.findTreatmentRowById(tx, appointment.packageTreatmentId);
      if (treatmentRow) {
        await repo.releaseSession(tx, appointment.packageId, treatmentRow.treatmentId);
      }
    }

    await tx
      .update(appointments)
      .set({ packageId: null, packageTreatmentId: null })
      .where(eq(appointments.id, appointmentId));
  });
}

export async function use(
  db: TenantDbOrTx,
  packageId: string,
  treatmentId: string,
): Promise<{ pkg: Package; completed: boolean }> {
  const updated = await repo.consumeSession(db, packageId, treatmentId);
  if (updated) {
    return { pkg: updated, completed: !updated.active };
  }
  const existing = await repo.findRaw(db, packageId);
  if (!existing) throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
  throw Errors.conflict('El paquete no tiene sesiones disponibles', 'PACKAGE_EXHAUSTED');
}

export async function useWithDetails(db: TenantDb, packageId: string, treatmentId: string) {
  const { completed } = await use(db, packageId, treatmentId);
  const pkg = await assembleOne(db, packageId);
  return { package: pkg!, completed };
}

export async function release(db: TenantDbOrTx, packageId: string, treatmentId: string): Promise<void> {
  await repo.releaseSession(db, packageId, treatmentId);
}

type PkgStatus = 'active' | 'completed' | 'cancelled';

export async function changeAppointmentPackage(
  db: TenantDb,
  appointmentId: string,
  newPackageId: string,
): Promise<{
  oldPackage: { id: string; name: string; usedSessions: number; status: PkgStatus };
  newPackage: { id: string; name: string; usedSessions: number; status: PkgStatus };
  paymentsMoved: number;
}> {
  return db.transaction(async (tx) => {
    const [appt] = await tx
      .select()
      .from(appointments)
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!appt) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');
    if (!appt.packageId || !appt.packageTreatmentId) {
      throw Errors.badRequest('El turno no tiene paquete vinculado', 'APPOINTMENT_NOT_LINKED_TO_PACKAGE');
    }
    if (appt.packageId === newPackageId) {
      throw Errors.badRequest('El paquete seleccionado es el mismo que el actual', 'PACKAGE_SAME_AS_CURRENT');
    }

    const [[oldPkg], [newPkg], [oldTreatmentRow], [newTreatmentRow]] = await Promise.all([
      tx
        .select()
        .from(packages)
        .where(eq(packages.id, appt.packageId!))
        .limit(1),
      tx
        .select()
        .from(packages)
        .where(and(eq(packages.id, newPackageId), isNull(packages.deletedAt)))
        .limit(1),
      tx
        .select()
        .from(packageTreatments)
        .where(eq(packageTreatments.id, appt.packageTreatmentId))
        .limit(1),
      tx
        .select()
        .from(packageTreatments)
        .where(
          and(
            eq(packageTreatments.packageId, newPackageId),
            eq(packageTreatments.treatmentId, appt.treatmentId),
          ),
        )
        .limit(1),
    ]);

    if (!newPkg) throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
    if (newPkg.clientId !== appt.clientId) {
      throw Errors.badRequest(
        'El paquete no pertenece al cliente de este turno',
        'PACKAGE_CLIENT_MISMATCH',
      );
    }
    if (newPkg.status !== 'active') {
      throw Errors.badRequest('El paquete seleccionado no está activo', 'PACKAGE_NOT_ACTIVE');
    }
    if (!newTreatmentRow) {
      throw Errors.badRequest(
        'El paquete seleccionado no incluye el servicio de este turno',
        'PACKAGE_TREATMENT_NOT_FOUND',
      );
    }
    if (newTreatmentRow.sessionsUsed >= newTreatmentRow.sessionsCount) {
      const [t] = await tx
        .select({ name: treatments.name })
        .from(treatments)
        .where(eq(treatments.id, appt.treatmentId))
        .limit(1);
      throw Errors.conflict(
        `El paquete seleccionado no tiene sesiones disponibles de ${t?.name ?? 'tratamiento'}`,
        'PACKAGE_TREATMENT_EXHAUSTED',
      );
    }

    const oldPackageId = appt.packageId;

    // Release session from old package — skip if it was cancelled or soft-deleted,
    // those are terminal states and don't need session counts adjusted.
    const oldPkgIsActive = oldPkg && !oldPkg.deletedAt && oldPkg.status !== 'cancelled';
    if (oldTreatmentRow && oldPkgIsActive) {
      await tx
        .update(packageTreatments)
        .set({ sessionsUsed: sql`GREATEST(0, ${packageTreatments.sessionsUsed} - 1)` })
        .where(eq(packageTreatments.id, oldTreatmentRow.id));
      await tx
        .update(packages)
        .set({
          usedSessions: sql`(SELECT COALESCE(SUM(sessions_used), 0) FROM package_treatments WHERE package_id = ${oldPackageId})::int`,
          active: true,
          status: 'active',
        })
        .where(eq(packages.id, oldPackageId));
    }

    // Consume session from new package
    await tx
      .update(packageTreatments)
      .set({ sessionsUsed: sql`${packageTreatments.sessionsUsed} + 1` })
      .where(eq(packageTreatments.id, newTreatmentRow.id));
    await tx
      .update(packages)
      .set({
        usedSessions: sql`(SELECT COALESCE(SUM(sessions_used), 0) FROM package_treatments WHERE package_id = ${newPackageId})::int`,
        active: sql`(SELECT COALESCE(SUM(sessions_used), 0) FROM package_treatments WHERE package_id = ${newPackageId}) < ${packages.totalSessions}`,
        status: sql`CASE WHEN (SELECT COALESCE(SUM(sessions_used), 0) FROM package_treatments WHERE package_id = ${newPackageId}) >= ${packages.totalSessions} THEN 'completed'::text ELSE 'active'::text END`,
      })
      .where(eq(packages.id, newPackageId));

    // Move payments when we can unambiguously identify which payments belong to this
    // appointment:
    // - per_session + usedSessions === 1: only one session was ever used in this
    //   package, so every packagePayment row is for this appointment.
    // - full_payment + terminal state: the whole package was wrong, move everything.
    // We don't move per_session payments when usedSessions > 1 because there's no
    // appointmentId on packagePayments to know which payment is for which session.
    const shouldMovePayments =
      (oldPkg?.paymentMode === 'per_session' && oldPkg.usedSessions === 1) ||
      (!oldPkgIsActive && oldPkg?.paymentMode === 'full_payment');
    let paymentsMoved = 0;
    if (shouldMovePayments) {
      const moved = await tx
        .update(packagePayments)
        .set({ packageId: newPackageId })
        .where(eq(packagePayments.packageId, oldPackageId))
        .returning({ id: packagePayments.id });
      paymentsMoved = moved.length;
    }

    // Update appointment
    await tx
      .update(appointments)
      .set({ packageId: newPackageId, packageTreatmentId: newTreatmentRow.id })
      .where(eq(appointments.id, appointmentId));

    const [[updatedOld], [updatedNew]] = await Promise.all([
      tx
        .select({ id: packages.id, name: packages.name, usedSessions: packages.usedSessions, status: packages.status })
        .from(packages)
        .where(eq(packages.id, oldPackageId))
        .limit(1),
      tx
        .select({ id: packages.id, name: packages.name, usedSessions: packages.usedSessions, status: packages.status })
        .from(packages)
        .where(eq(packages.id, newPackageId))
        .limit(1),
    ]);

    return {
      oldPackage: updatedOld! as { id: string; name: string; usedSessions: number; status: PkgStatus },
      newPackage: updatedNew! as { id: string; name: string; usedSessions: number; status: PkgStatus },
      paymentsMoved,
    };
  });
}
