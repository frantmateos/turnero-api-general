import type { FastifyBaseLogger } from 'fastify';
import type { TenantDb } from '../../db/index.js';
import { Errors } from '../../lib/errors.js';
import { sendDepositLinkEmail } from '../../lib/email.js';
import { sendDepositLinkWhatsapp } from '../../lib/whatsapp.js';
import * as repo from './repository.js';

// Envía el link de pago de la seña por email o WhatsApp al paciente del turno.
export async function sendLink(
  db: TenantDb,
  appointmentId: string,
  channel: 'email' | 'whatsapp',
  log: FastifyBaseLogger,
): Promise<void> {
  const deposit = await repo.latestByAppointment(db, appointmentId);
  if (!deposit || deposit.provider !== 'mercadopago' || deposit.status !== 'pending' || !deposit.initPoint) {
    throw Errors.conflict('No hay un link de seña pendiente para enviar', 'DEPOSIT_LINK_UNAVAILABLE');
  }

  const appt = await repo.appointmentForDeposit(db, appointmentId);
  if (!appt) throw Errors.notFound('Turno no encontrado', 'APPOINTMENT_NOT_FOUND');

  const settings = await repo.readDepositSettings(db);
  const clinicName = settings['clinic_name'] ?? '';
  const clientName = appt.clientFirstName ?? '';

  if (channel === 'email') {
    if (!appt.clientEmail) {
      throw Errors.badRequest('El paciente no tiene email cargado', 'CLIENT_EMAIL_MISSING');
    }
    await sendDepositLinkEmail(appt.clientEmail, {
      link: deposit.initPoint,
      amount: deposit.amount,
      clinicName,
      clientName,
      treatmentName: appt.treatmentName,
    });
    log.info({ appointmentId, depositId: deposit.id }, 'Link de seña enviado por email');
    return;
  }

  // WhatsApp
  if (!appt.clientPhone) {
    throw Errors.badRequest('El paciente no tiene teléfono cargado', 'CLIENT_PHONE_MISSING');
  }
  await sendDepositLinkWhatsapp(appt.clientPhone, {
    link: deposit.initPoint,
    amount: deposit.amount,
    clinicName,
    clientName,
    treatmentName: appt.treatmentName,
  });
  log.info({ appointmentId, depositId: deposit.id }, 'Link de seña enviado por WhatsApp');
}
