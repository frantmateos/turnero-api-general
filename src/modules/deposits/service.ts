import type { FastifyBaseLogger } from 'fastify';
import { config } from '../../config/index.js';
import type { TenantDb } from '../../db/index.js';
import type { AppointmentDeposit } from '../../db/tenant/schema.js';
import { AppError, Errors } from '../../lib/errors.js';
import { getValidAccessToken } from '../mp-connect/service.js';
import {
  createPreference,
  getPayment,
  refundPayment,
  searchPaymentsByExternalReference,
  type MpPaymentDetail,
} from './mp-payments.client.js';
import * as repo from './repository.js';

// fixed = monto fijo; percent = % del precio; full = 100% del precio.
export type DepositMode = 'fixed' | 'percent' | 'full';

export interface DepositPolicy {
  enabled: boolean;
  mode: DepositMode;
  amount: number; // para mode='fixed'
  percent: number; // para mode='percent' (0-100)
  expiryMinutes: number;
  cancellationHours: number;
  clinicName: string;
}

const DEFAULT_EXPIRY_MINUTES = 1440; // 24h — el link puede pagarse en diferido

export function parsePolicy(map: Record<string, string>): DepositPolicy {
  const mode = (map['deposit_mode'] as DepositMode) || 'fixed';
  return {
    enabled: map['deposit_enabled'] === 'true',
    mode: mode === 'percent' || mode === 'full' ? mode : 'fixed',
    amount: Number(map['deposit_amount'] ?? '0') || 0,
    percent: Number(map['deposit_percent'] ?? '0') || 0,
    expiryMinutes: Number(map['deposit_expiry_minutes'] ?? '') || DEFAULT_EXPIRY_MINUTES,
    cancellationHours: Number(map['deposit_cancellation_hours'] ?? '0') || 0,
    clinicName: map['clinic_name'] ?? '',
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// Resuelve el monto de seña para un turno: el override por tratamiento pisa la
// política global. Devuelve null si no corresponde cobrar seña (deshabilitada,
// sin precio, o monto <= 0).
export function computeDeposit(
  policy: DepositPolicy,
  input: { price: string | null; treatmentDepositMode: string | null; treatmentDepositValue: string | null },
): number | null {
  const price = input.price != null ? Number(input.price) : null;

  // Override por tratamiento (si tiene deposit_mode seteado).
  const override = input.treatmentDepositMode as DepositMode | null;
  let mode: DepositMode;
  let amount: number;
  let percent: number;
  if (override === 'fixed' || override === 'percent' || override === 'full') {
    mode = override;
    amount = Number(input.treatmentDepositValue ?? '0') || 0;
    percent = Number(input.treatmentDepositValue ?? '0') || 0;
  } else {
    if (!policy.enabled) return null;
    mode = policy.mode;
    amount = policy.amount;
    percent = policy.percent;
  }

  let result: number;
  if (mode === 'fixed') {
    result = amount;
  } else if (mode === 'percent') {
    if (price == null) return null;
    result = (price * percent) / 100;
  } else {
    // full
    if (price == null) return null;
    result = price;
  }

  result = round2(result);
  if (!(result > 0)) return null;
  // Nunca cobrar más que el precio del turno como seña.
  if (price != null && result > price) result = price;
  return result;
}

export interface DepositView {
  id: string;
  appointmentId: string;
  provider: string;
  amount: string;
  status: string;
  initPoint: string | null;
  expiresAt: Date | null;
  paidAt: Date | null;
  createdAt: Date;
}

function toView(d: AppointmentDeposit): DepositView {
  return {
    id: d.id,
    appointmentId: d.appointmentId,
    provider: d.provider,
    amount: d.amount,
    status: d.status,
    initPoint: d.initPoint,
    expiresAt: d.expiresAt,
    paidAt: d.paidAt,
    createdAt: d.createdAt,
  };
}

// Estado de la seña de un turno (para el modal de la agenda).
export async function getForAppointment(db: TenantDb, appointmentId: string): Promise<DepositView | null> {
  const d = await repo.latestByAppointment(db, appointmentId);
  return d ? toView(d) : null;
}

// Crea (o reutiliza) un link de pago de seña por MercadoPago para un turno.
// `opts.backUrl` permite redirigir a otra pantalla al volver de MP (p.ej. la
// página pública de gestión, en el pay-to-book de la auto-reserva).
export async function createLink(
  tenantId: string,
  db: TenantDb,
  appointmentId: string,
  log: FastifyBaseLogger,
  opts: { backUrl?: string; expiryMinutes?: number } = {},
): Promise<DepositView> {
  const appt = await repo.appointmentForDeposit(db, appointmentId);
  if (!appt) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');

  // Si ya hay una seña online pendiente vigente, la reutilizamos (no duplicar).
  const existing = await repo.findActivePendingByAppointment(db, appointmentId);
  if (existing && existing.provider === 'mercadopago' && existing.initPoint) {
    return toView(existing);
  }

  const policy = parsePolicy(await repo.readDepositSettings(db));
  const amount = computeDeposit(policy, {
    price: appt.price,
    treatmentDepositMode: appt.treatmentDepositMode,
    treatmentDepositValue: appt.treatmentDepositValue,
  });
  if (amount == null) {
    throw Errors.badRequest('No hay una seña configurada para este turno', 'DEPOSIT_NOT_APPLICABLE');
  }

  // Token del tenant (lanza MP_NOT_LINKED si no vinculó su cuenta).
  const token = await getValidAccessToken(tenantId);

  // El HOLD de pay-to-book usa un expiry corto (opts.expiryMinutes) para no
  // bloquear el cupo si el cliente abandona el pago; la seña sobre un turno ya
  // existente usa el expiry configurado (link para pagar en diferido).
  const expiresAt = new Date(Date.now() + (opts.expiryMinutes ?? policy.expiryMinutes) * 60_000);
  const deposit = await repo.insertDeposit(db, {
    appointmentId,
    provider: 'mercadopago',
    amount,
    status: 'pending',
    expiresAt,
  });

  // external_reference = "<tenantId>:<depositId>": el webhook resuelve el token
  // y el schema del tenant desde el tenantId, y el deposit desde el depositId.
  const externalReference = `${tenantId}:${deposit.id}`;
  // El notification_url lleva tid/did en la query para que el webhook resuelva
  // tenant+deposit sin tener que consultar el pago primero (MP preserva nuestra
  // query string y le agrega la suya). external_reference queda como respaldo
  // para la conciliación.
  const pref = await createPreference(token, {
    amount,
    title: `Seña - ${appt.treatmentName}`,
    externalReference,
    notificationUrl: `${config.apiUrl}/webhooks/mp-deposits?tid=${tenantId}&did=${deposit.id}`,
    backUrl: opts.backUrl ?? `${config.appUrl}/${tenantId}/agenda?deposit=paid`,
    expiresAtIso: expiresAt.toISOString(),
  });

  await repo.setMpMeta(db, deposit.id, {
    mpPreferenceId: pref.id,
    externalReference,
    initPoint: pref.init_point!,
  });
  await repo.setAppointmentDepositMeta(db, appointmentId, { status: 'pending', amount });

  log.info({ appointmentId, depositId: deposit.id, amount }, 'Link de seña creado');
  return { ...toView(deposit), initPoint: pref.init_point!, status: 'pending' };
}

// Registra una seña cobrada por fuera de MP (transferencia o efectivo). Se marca
// aprobada de una y se registra como appointment_payment (descuenta en caja).
export async function registerManual(
  db: TenantDb,
  appointmentId: string,
  input: { provider: 'transfer' | 'cash'; amount?: number },
  log: FastifyBaseLogger,
): Promise<DepositView> {
  const appt = await repo.appointmentForDeposit(db, appointmentId);
  if (!appt) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');

  let amount = input.amount;
  if (amount == null) {
    const policy = parsePolicy(await repo.readDepositSettings(db));
    amount =
      computeDeposit(policy, {
        price: appt.price,
        treatmentDepositMode: appt.treatmentDepositMode,
        treatmentDepositValue: appt.treatmentDepositValue,
      }) ?? undefined;
  }
  if (amount == null || !(amount > 0)) {
    throw Errors.badRequest('Indicá el monto de la seña', 'DEPOSIT_AMOUNT_REQUIRED');
  }

  const deposit = await repo.insertDeposit(db, {
    appointmentId,
    provider: input.provider,
    amount,
    status: 'pending',
  });
  const method = input.provider === 'transfer' ? 'transfer' : 'cash';
  await repo.markApprovedAtomic(db, {
    depositId: deposit.id,
    appointmentId,
    amount: String(amount),
    method,
  });

  log.info({ appointmentId, depositId: deposit.id, provider: input.provider }, 'Seña manual registrada');
  const updated = await repo.findById(db, deposit.id);
  return toView(updated!);
}

// Aplica el resultado de un pago de MP a la seña (desde webhook o conciliación).
// No confía en el estado que trae el evento: recibe el pago ya consultado a MP.
export async function applyPayment(
  db: TenantDb,
  deposit: AppointmentDeposit,
  payment: MpPaymentDetail,
  log: FastifyBaseLogger,
): Promise<void> {
  const status = payment.status;
  if (status === 'approved') {
    const applied = await repo.markApprovedAtomic(db, {
      depositId: deposit.id,
      appointmentId: deposit.appointmentId,
      amount: deposit.amount,
      method: 'mercadopago',
      mpPaymentId: String(payment.id),
    });
    if (applied) log.info({ depositId: deposit.id, mpPaymentId: payment.id }, 'Seña aprobada por MercadoPago');
  } else if (status === 'rejected' || status === 'cancelled') {
    if (deposit.status === 'pending') {
      await repo.setStatus(db, deposit.id, 'rejected');
      await repo.setAppointmentDepositMeta(db, deposit.appointmentId, { status: 'none' });
      log.info({ depositId: deposit.id, status }, 'Pago de seña rechazado/cancelado');
    }
  }
  // pending / in_process: no-op (esperamos el evento definitivo).
}

// Reembolsa una seña aprobada (total). Auto-reembolso también al cancelar el
// turno del lado del negocio (se llama desde appointments).
export async function refund(
  tenantId: string,
  db: TenantDb,
  depositId: string,
  log: FastifyBaseLogger,
): Promise<void> {
  const deposit = await repo.findById(db, depositId);
  if (!deposit) throw Errors.notFound('Seña no encontrada', 'DEPOSIT_NOT_FOUND');
  if (deposit.status !== 'approved') {
    throw Errors.conflict('Solo se puede reembolsar una seña aprobada', 'DEPOSIT_NOT_REFUNDABLE');
  }

  if (deposit.provider === 'mercadopago') {
    if (!deposit.mpPaymentId) {
      throw new AppError(409, 'DEPOSIT_NO_PAYMENT', 'La seña no tiene un pago de MercadoPago asociado');
    }
    const token = await getValidAccessToken(tenantId);
    await refundPayment(token, deposit.mpPaymentId);
  }

  await repo.reverseDepositAtomic(db, {
    depositId: deposit.id,
    appointmentId: deposit.appointmentId,
    amount: deposit.amount,
    refundAmount: Number(deposit.amount),
  });
  log.info({ depositId: deposit.id, provider: deposit.provider }, 'Seña reembolsada');
}

// Expira una seña online vencida (link no pagado). Usado por el job.
export async function expire(db: TenantDb, deposit: AppointmentDeposit, log: FastifyBaseLogger): Promise<void> {
  if (deposit.status !== 'pending') return;
  // HOLD de auto-reserva no pagado → liberar el cupo borrando el turno (la seña
  // 'expired' cascadea). Si no era un HOLD, es una seña sobre un turno existente:
  // solo se expira el link.
  const released = await repo.releaseBookingHold(db, deposit.appointmentId);
  if (released) {
    log.info(
      { depositId: deposit.id, appointmentId: deposit.appointmentId },
      'HOLD de auto-reserva liberado por seña vencida',
    );
    return;
  }
  await repo.setStatus(db, deposit.id, 'expired');
  await repo.setAppointmentDepositMeta(db, deposit.appointmentId, { status: 'expired' });
  log.info({ depositId: deposit.id }, 'Seña expirada');
}

// Consulta el pago real en MP y aplica el resultado (usado por webhook y job).
export async function reconcilePayment(
  tenantId: string,
  db: TenantDb,
  deposit: AppointmentDeposit,
  paymentId: string,
  log: FastifyBaseLogger,
): Promise<void> {
  const token = await getValidAccessToken(tenantId);
  const payment = await getPayment(token, paymentId);
  await applyPayment(db, deposit, payment, log);
}

// Concilia una seña pendiente cuyo webhook pudo perderse: busca el pago por
// external_reference y, si hay uno aprobado, lo aplica. Usado por el job.
export async function reconcilePendingDeposit(
  tenantId: string,
  db: TenantDb,
  deposit: AppointmentDeposit,
  log: FastifyBaseLogger,
): Promise<void> {
  if (!deposit.externalReference) return;
  const token = await getValidAccessToken(tenantId);
  const payments = await searchPaymentsByExternalReference(token, deposit.externalReference);
  const approved = payments.find((p) => p.status === 'approved');
  if (approved) {
    await applyPayment(db, deposit, approved, log);
  }
}
