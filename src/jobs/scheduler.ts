import cron, { type ScheduledTask } from 'node-cron';
import { sql } from '../db/index.js';
import { moduleLogger } from '../lib/logger.js';
import { runTrialEnforcement } from './trial-enforcement.job.js';
import { runTrialReminder } from './trial-reminder.job.js';
import { runPastDueEnforcement } from './past-due-enforcement.job.js';
import { runPastDueReminder } from './past-due-reminder.job.js';
import { runCardExpiryReminder } from './card-expiry-reminder.job.js';
import { runSubscriptionExpiry } from './subscription-expiry.job.js';
import { runBillingReconciliation } from './billing-reconciliation.job.js';
import { runRefreshTokenPurge } from './refresh-token-purge.job.js';
import { runAppointmentReminder } from './appointment-reminder.job.js';
import { runWhatsappReminder } from './whatsapp-reminder.job.js';
import { runDepositReconciliation } from './deposit-reconciliation.job.js';
import { runBookingRequestExpiry } from './booking-request-expiry.job.js';

const log = moduleLogger('scheduler');
const TIMEZONE = 'America/Argentina/Buenos_Aires';
const DAILY_AT_MIDNIGHT = '0 0 * * *'; // 00:00 hora Argentina (inicio del día)
const DAILY_AT_10 = '0 10 * * *'; // 10:00 ART — recordatorios de turnos de mañana
// Cada 10 min: los recordatorios por WhatsApp tienen offsets configurables
// (48/24/4 hs antes del turno), no una hora fija de envío.
const EVERY_10_MIN = '*/10 * * * *';
// Cada 15 min: concilia señas (webhook perdido) y expira links vencidos.
const EVERY_15_MIN = '*/15 * * * *';

// Corre el job bajo un advisory lock de Postgres para que, con 2+ instancias
// del API (o deploys solapados), cada job corra una sola vez. Se usa el lock
// transaccional (xact) dentro de sql.begin: queda atado a UNA conexión y se
// libera automáticamente al cerrar la transacción, incluso si el job crashea.
async function withJobLock(name: string, fn: () => Promise<void>): Promise<void> {
  await sql.begin(async (tx) => {
    const [row] = await tx<[{ locked: boolean }]>`
      SELECT pg_try_advisory_xact_lock(hashtext(${name})) AS locked
    `;
    if (!row?.locked) {
      log.info({ job: name }, 'Lock ocupado: otra instancia está corriendo el job');
      return;
    }
    await fn();
  });
}

function scheduleCron(name: string, expr: string, fn: () => Promise<void>): ScheduledTask {
  return cron.schedule(
    expr,
    () => {
      void withJobLock(name, fn).catch((err) => log.error({ err, job: name }, 'Job falló'));
    },
    { timezone: TIMEZONE, name },
  );
}

function scheduleDaily(name: string, fn: () => Promise<void>): ScheduledTask {
  return scheduleCron(name, DAILY_AT_MIDNIGHT, fn);
}

// Programa los jobs diarios. Devuelve los handles para poder detenerlos
// en el shutdown.
export function registerJobs(): ScheduledTask[] {
  const tasks = [
    scheduleDaily('trial-enforcement', runTrialEnforcement),
    scheduleDaily('trial-reminder', runTrialReminder),
    scheduleDaily('past-due-enforcement', runPastDueEnforcement),
    scheduleDaily('past-due-reminder', runPastDueReminder),
    scheduleDaily('card-expiry-reminder', runCardExpiryReminder),
    scheduleDaily('subscription-expiry', runSubscriptionExpiry),
    scheduleDaily('billing-reconciliation', runBillingReconciliation),
    scheduleDaily('refresh-token-purge', runRefreshTokenPurge),
    scheduleCron('appointment-reminder', DAILY_AT_10, runAppointmentReminder),
    scheduleCron('whatsapp-reminder', EVERY_10_MIN, runWhatsappReminder),
    scheduleCron('deposit-reconciliation', EVERY_15_MIN, runDepositReconciliation),
    scheduleCron('booking-request-expiry', DAILY_AT_MIDNIGHT, runBookingRequestExpiry),
  ];
  log.info(
    'Jobs programados (diarios: billing 00:00 ART, email 10:00 ART; WhatsApp cada 10 min)',
  );
  return tasks;
}
