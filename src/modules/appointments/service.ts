import type { FastifyBaseLogger } from 'fastify';
import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import { toMoney } from '../../lib/money.js';
import { resolveRange } from '../../lib/date-range.js';
import type { TenantDb } from '../../db/index.js';
import { ensureCashRegisterOpenToday } from '../cash-register/service.js';
import { use as usePackage, release as releasePackage } from '../packages/service.js';
import * as depositsRepo from '../deposits/repository.js';
import { refund as refundDeposit } from '../deposits/service.js';
import * as repo from './repository.js';
import type {
  CreateAppointmentBody,
  ListAppointmentsQuery,
  RecordPaymentBody,
  UpdateAppointmentBody,
} from './schema.js';

async function getByIdFull(db: TenantDb, id: string) {
  const [row, payments] = await Promise.all([
    repo.findDetailed(db, id),
    repo.paymentsForAppointment(db, id),
  ]);
  if (!row) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');
  return { ...row, payments };
}

export async function list(db: TenantDb, query: Static<typeof ListAppointmentsQuery>) {
  // Sin filtros el listado devolvería la historia completa: default = hoy.
  // maxDays 366: reportes consume rangos de hasta un año de este endpoint.
  if (query.date) return repo.list(db, { date: query.date });
  const range = resolveRange(query, { defaultDays: 1, maxDays: 366 });
  return repo.list(db, range);
}

export async function getById(db: TenantDb, id: string) {
  return getByIdFull(db, id);
}

export async function create(db: TenantDb, body: Static<typeof CreateAppointmentBody>) {
  const [treatment, employeeExists, pkg] = await Promise.all([
    repo.treatmentInfo(db, body.treatmentId),
    body.employeeId ? repo.employeeExists(db, body.employeeId) : Promise.resolve(true),
    body.packageId ? repo.packageInfo(db, body.packageId) : Promise.resolve(null),
  ]);

  if (!treatment) throw Errors.notFound('Tratamiento no encontrado', 'TREATMENT_NOT_FOUND');

  if (body.employeeId && !employeeExists) {
    throw Errors.notFound('Empleada no encontrada', 'EMPLOYEE_NOT_FOUND');
  }

  if (body.packageId) {
    if (!pkg) throw Errors.notFound('Paquete no encontrado', 'PACKAGE_NOT_FOUND');
    if (!pkg.active) throw Errors.conflict('El paquete no está activo', 'PACKAGE_INACTIVE');
    if (pkg.usedSessions >= pkg.totalSessions) {
      throw Errors.conflict('Este paquete ya no tiene sesiones disponibles', 'PACKAGE_EXHAUSTED');
    }
    const included = await repo.packageIncludesTreatment(db, body.packageId, body.treatmentId);
    if (!included) {
      throw Errors.conflict(
        `El tratamiento elegido no está incluido en el paquete "${pkg.name}"`,
        'TREATMENT_NOT_IN_PACKAGE',
      );
    }
  }

  const duration = body.durationMinutes ?? treatment.durationMinutes;
  const start = new Date(body.datetime);
  const end = new Date(start.getTime() + duration * 60_000);

  if (await repo.hasOverlap(db, { room: body.room, start, end })) {
    throw Errors.conflict('La camilla ya está ocupada en ese horario', 'APPOINTMENT_OVERLAP');
  }

  let paymentStatus: 'unpaid' | 'covered_by_package' = 'unpaid';
  let price: string | null;
  if (pkg) {
    if (pkg.paymentMode === 'full_payment') {
      paymentStatus = 'covered_by_package';
      price = '0.00';
    } else {
      paymentStatus = 'unpaid';
      price = treatment.price;
    }
  } else {
    price = body.price != null ? toMoney(body.price) : treatment.price;
  }

  const created = await repo.create(db, {
    clientId: body.clientId ?? null,
    treatmentId: body.treatmentId,
    employeeId: body.employeeId ?? null,
    packageId: body.packageId ?? null,
    packageTreatmentId: body.packageTreatmentId ?? null,
    room: body.room,
    datetime: start,
    durationMinutes: duration,
    attendance: 'expected',
    paymentStatus,
    amountPaid: '0',
    price,
    notes: body.notes ?? null,
  });

  return getByIdFull(db, created.id);
}

export async function update(db: TenantDb, id: string, body: Static<typeof UpdateAppointmentBody>) {
  const [existing, employeeExists, treatment] = await Promise.all([
    repo.findRaw(db, id),
    body.employeeId ? repo.employeeExists(db, body.employeeId) : Promise.resolve(true),
    body.treatmentId ? repo.treatmentInfo(db, body.treatmentId) : Promise.resolve(null),
  ]);
  if (!existing) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');

  if (body.employeeId && !employeeExists) {
    throw Errors.notFound('Empleada no encontrada', 'EMPLOYEE_NOT_FOUND');
  }

  if (body.treatmentId && !treatment) {
    throw Errors.notFound('Tratamiento no encontrado', 'TREATMENT_NOT_FOUND');
  }

  if (body.datetime || body.room !== undefined) {
    const start = body.datetime ? new Date(body.datetime) : existing.datetime;
    const end = new Date(start.getTime() + existing.durationMinutes * 60_000);
    const room = body.room ?? existing.room;
    if (await repo.hasOverlap(db, { room, start, end, excludeId: id })) {
      throw Errors.conflict('La camilla ya está ocupada en ese horario', 'APPOINTMENT_OVERLAP');
    }
  }

  const newPrice =
    body.price !== undefined
      ? body.price != null ? toMoney(body.price) : null
      : body.treatmentId && treatment
        ? treatment.price
        : undefined;

  // Reprogramar resetea los recordatorios: sin esto el paciente recibiría el
  // recordatorio con la fecha vieja (o ninguno) y su confirmación previa
  // dejaría de tener sentido para el horario nuevo.
  const rescheduled = Boolean(
    body.datetime && new Date(body.datetime).getTime() !== existing.datetime.getTime(),
  );

  await repo.update(db, id, {
    ...(body.datetime ? { datetime: new Date(body.datetime) } : {}),
    ...(body.room !== undefined ? { room: body.room } : {}),
    ...(body.treatmentId ? { treatmentId: body.treatmentId } : {}),
    ...(body.employeeId !== undefined ? { employeeId: body.employeeId } : {}),
    ...(newPrice !== undefined ? { price: newPrice } : {}),
    ...(body.notes !== undefined ? { notes: body.notes } : {}),
    ...(rescheduled
      ? { reminderSentAt: null, confirmationStatus: 'none', confirmationAt: null }
      : {}),
  });

  if (rescheduled) await repo.supersedeReminders(db, id);

  return getByIdFull(db, id);
}

export async function updateAttendance(
  db: TenantDb,
  id: string,
  attendance: 'present' | 'absent',
) {
  const existing = await repo.findRaw(db, id);
  if (!existing) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');

  const now = new Date();
  const diff = existing.datetime.getTime() - now.getTime();
  if (diff > 30 * 60_000) {
    throw Errors.badRequest(
      'No se puede registrar asistencia de un turno muy futuro',
      'APPOINTMENT_TOO_FUTURE',
    );
  }

  // Consumo/liberación de sesión y asistencia en una sola transacción: un
  // crash intermedio no puede dejar la sesión consumida sin marcar presente.
  await db.transaction(async (tx) => {
    if (attendance === 'present' && existing.attendance !== 'present' && existing.packageId) {
      try {
        await usePackage(tx, existing.packageId, existing.treatmentId);
      } catch {
        // Package exhausted: mark present anyway without blocking.
        // consumeSession corre como SAVEPOINT, el fallo no invalida la tx.
      }
    }

    if (attendance === 'absent' && existing.attendance === 'present' && existing.packageId) {
      await releasePackage(tx, existing.packageId, existing.treatmentId);
    }

    // Contador de ausencias del paciente → auto-bloqueo del booking online. Solo
    // ausencias reales (turno no rechazado). Las cancelaciones van por otro camino.
    if (existing.clientId && existing.bookingStatus !== 'rejected') {
      if (attendance === 'absent' && existing.attendance !== 'absent') {
        const count = await repo.adjustClientNoShow(tx, existing.clientId, 1);
        const threshold = await repo.settingInt(tx, 'booking_autoblock_noshows', 0);
        if (threshold > 0 && count >= threshold) {
          await repo.blockClientFromBooking(tx, existing.clientId);
        }
      } else if (attendance === 'present' && existing.attendance === 'absent') {
        await repo.adjustClientNoShow(tx, existing.clientId, -1);
      }
    }

    await repo.setAttendance(tx, id, attendance);
  });
  return getByIdFull(db, id);
}

export async function recordPayment(
  db: TenantDb,
  id: string,
  body: Static<typeof RecordPaymentBody>,
  log: FastifyBaseLogger,
) {
  const [, existing] = await Promise.all([ensureCashRegisterOpenToday(db, body.localDate!), repo.findRaw(db, id)]);
  if (!existing) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');

  if (existing.paymentStatus === 'covered_by_package') {
    throw Errors.conflict(
      'El turno está cubierto por un paquete',
      'APPOINTMENT_COVERED_BY_PACKAGE',
    );
  }
  if (existing.price == null) {
    throw Errors.conflict('El turno no tiene precio asignado', 'APPOINTMENT_NO_PRICE');
  }

  const amount = Number(body.amount);
  if (amount <= 0) throw Errors.badRequest('El monto debe ser mayor a 0', 'INVALID_AMOUNT');

  const balance = Number(existing.price) - Number(existing.amountPaid);
  if (amount > balance + 0.001) {
    throw Errors.conflict('El monto excede el saldo pendiente', 'AMOUNT_EXCEEDS_BALANCE');
  }

  await repo.addPaymentAtomic(db, {
    appointmentId: id,
    amount,
    method: body.method,
    notes: body.notes ?? null,
  });
  log.info({ appointmentId: id, amount, method: body.method }, 'Pago de turno registrado');

  return getByIdFull(db, id);
}

export async function deletePayment(
  db: TenantDb,
  appointmentId: string,
  paymentId: string,
  role: string,
  localDate: string,
  log: FastifyBaseLogger,
) {
  if (role !== 'owner' && role !== 'admin') {
    throw Errors.forbidden('Solo owner o admin pueden eliminar cobros', 'INSUFFICIENT_ROLE');
  }

  const [, payment] = await Promise.all([
    ensureCashRegisterOpenToday(db, localDate),
    repo.findPaymentById(db, paymentId),
  ]);
  if (!payment || payment.appointmentId !== appointmentId) {
    throw Errors.notFound('Pago no encontrado', 'PAYMENT_NOT_FOUND');
  }

  const updated = await repo.deletePaymentAtomic(db, { appointmentId, paymentId, localDate });
  if (!updated) {
    throw Errors.conflict('El pago no pertenece a la caja de hoy', 'CASH_REGISTER_NOT_OPEN');
  }
  log.info({ appointmentId, paymentId, amount: Number(payment.amount) }, 'Cobro de turno eliminado');

  return getByIdFull(db, appointmentId);
}

// Qué hacer con una seña ya cobrada al cancelar el turno. 'refund' devuelve la
// plata en MercadoPago y elimina el turno; 'retain' la conserva como ingreso y
// hace soft-cancel (el turno sale de la agenda pero queda el registro).
export type DepositAction = 'refund' | 'retain';

export async function deleteAppointment(
  tenantId: string,
  db: TenantDb,
  id: string,
  opts: { depositAction?: DepositAction },
  log: FastifyBaseLogger,
): Promise<void> {
  // Si el turno tiene una seña aprobada hay que decidir qué pasa con esa plata
  // antes de tocar el turno. Sin decisión explícita, cortamos (el front muestra
  // el modal de "reembolsar / retener").
  const deposit = await depositsRepo.latestByAppointment(db, id);
  const hasApprovedDeposit = deposit?.status === 'approved';

  if (hasApprovedDeposit) {
    if (!opts.depositAction) {
      throw Errors.conflict(
        'El turno tiene una seña cobrada: indicá si reembolsarla o retenerla',
        'DEPOSIT_DECISION_REQUIRED',
      );
    }

    if (opts.depositAction === 'retain') {
      // Conservar la seña como ingreso → soft-cancel (no se puede hard-delete un
      // turno con cobro; borraría el registro del ingreso y la auditoría MP).
      const cancelled = await repo.softCancel(db, id);
      if (!cancelled) {
        const existing = await repo.findRaw(db, id);
        if (!existing) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');
        // Ya estaba cancelado: idempotente.
      }
      log.info({ appointmentId: id, depositId: deposit!.id }, 'Turno cancelado reteniendo la seña');
      return;
    }

    // refund: devuelve en MP + reversa (deja amountPaid=0) y luego hard-delete.
    await refundDeposit(tenantId, db, deposit!.id, log);
  }

  // Delete + devolución de sesión en una sola transacción.
  await db.transaction(async (tx) => {
    const row = await repo.remove(tx, id);
    if (!row) {
      const existing = await repo.findRaw(tx, id);
      if (!existing) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');
      throw Errors.conflict(
        'No se puede eliminar un turno con cobro registrado',
        'APPOINTMENT_NOT_DELETABLE',
      );
    }

    // Mirror of updateAttendance: marking "present" consumed a package session,
    // so deleting a present appointment must give it back.
    if (row.attendance === 'present' && row.packageId) {
      await releasePackage(tx, row.packageId, row.treatmentId);
    }
  });
}

export async function pendingPayments(db: TenantDb, clientId?: string) {
  return repo.pendingPayments(db, clientId ? { clientId } : {});
}
