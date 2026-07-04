import { eq } from 'drizzle-orm';
import { db, getTenantPool } from '../db/index.js';
import { tenants } from '../db/global/schema.js';
import { moduleLogger } from '../lib/logger.js';
import { sendAppointmentReminderEmail } from '../lib/email.js';
import {
  claimReminder,
  findAppointmentsToRemind,
  getNotificationSettings,
  unclaimReminder,
} from './appointment-reminder.repository.js';

const log = moduleLogger('appointment-reminder');
const SEND_BATCH_SIZE = 5; // respeta el rate limit de Resend
const TENANT_CONCURRENCY = 8; // evita abrir un pool por tenant en simultáneo

// Job diario: recuerda por email los turnos de mañana. A diferencia de los otros
// jobs (que solo tocan tablas globales), este itera cada tenant y consulta su
// schema vía getTenantPool. Solo actúa en consultorios que activaron la
// notificación por email (opt-in en settings).
export async function runAppointmentReminder(): Promise<void> {
  const activeTenants = await db
    .select({ schemaName: tenants.schemaName })
    .from(tenants)
    .where(eq(tenants.active, true));

  log.info({ tenants: activeTenants.length }, 'Recordatorio de turnos iniciado');
  let totalSent = 0;

  for (let i = 0; i < activeTenants.length; i += TENANT_CONCURRENCY) {
    const batch = activeTenants.slice(i, i + TENANT_CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map((t) => processTenant(t.schemaName)),
    );
    results.forEach((r, idx) => {
      if (r.status === 'fulfilled') totalSent += r.value;
      else log.error({ err: r.reason, schema: batch[idx]?.schemaName }, 'Error en tenant');
    });
  }

  log.info({ sent: totalSent }, 'Recordatorio de turnos completado');
}

async function processTenant(schemaName: string): Promise<number> {
  const { client } = getTenantPool(schemaName);

  const settings = await getNotificationSettings(client);
  if (!settings.enabled) return 0;

  const candidates = await findAppointmentsToRemind(client);
  if (candidates.length === 0) return 0;

  let sent = 0;
  for (let i = 0; i < candidates.length; i += SEND_BATCH_SIZE) {
    const batch = candidates.slice(i, i + SEND_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map(async (appt) => {
        // Claim atómico antes de enviar: si otra corrida lo tomó, no duplicamos.
        if (!(await claimReminder(client, appt.id))) return false;
        try {
          await sendAppointmentReminderEmail(appt.email, {
            patientName: appt.clientFirstName,
            clinicName: settings.clinicName,
            when: new Date(appt.datetime),
            treatmentName: appt.treatmentName,
            professionalName: appt.employeeName,
            replyTo: settings.replyTo,
          });
        } catch (err) {
          await unclaimReminder(client, appt.id).catch((unclaimErr) =>
            log.error({ err: unclaimErr, id: appt.id }, 'Error revirtiendo claim'),
          );
          throw err;
        }
        return true;
      }),
    );
    results.forEach((r, idx) => {
      if (r.status === 'fulfilled') {
        if (r.value) sent += 1;
      } else {
        log.error({ err: r.reason, id: batch[idx]?.id }, 'Error enviando recordatorio');
      }
    });
  }

  if (sent > 0) log.info({ schema: schemaName, sent }, 'Recordatorios enviados');
  return sent;
}
