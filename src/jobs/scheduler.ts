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

// Tope de ejecución para un job corriendo bajo withJobLock. La conexión que
// sostiene el advisory lock queda "reservada" para postgres.js durante toda la
// corrida del job (ver abajo) — si el job se cuelga (ej. un fetch a una API
// externa sin su propio timeout), esa conexión nunca vuelve al pool global y
// termina afectando a todo lo demás que lo usa (login, registro, etc). Este
// timeout es la red de seguridad para cuando a un job individual se le escapa
// una llamada externa sin timeout propio.
const JOB_EXECUTION_TIMEOUT_MS = 60_000;

// Corre el job bajo un advisory lock de Postgres para que, con 2+ instancias
// del API (o deploys solapados), cada job corra una sola vez. Se usa el lock
// transaccional (xact) dentro de sql.begin: queda atado a UNA conexión y se
// libera automáticamente al cerrar la transacción, incluso si el job crashea.
//
// Si fn() no resuelve dentro de JOB_EXECUTION_TIMEOUT_MS, Promise.race gana con
// el timeout: sql.begin recibe un throw, hace ROLLBACK (libera el advisory lock
// y la conexión vuelve al pool) y relanza el error, que scheduleCron ya loguea
// con el nombre del job. El propio fn() sigue corriendo en segundo plano — este
// timeout no lo cancela, solo evita que su conexión quede cautiva para siempre.
async function withJobLock(name: string, fn: () => Promise<void>): Promise<void> {
  await sql.begin(async (tx) => {
    const [row] = await tx<[{ locked: boolean }]>`
      SELECT pg_try_advisory_xact_lock(hashtext(${name})) AS locked
    `;
    if (!row?.locked) {
      log.info({ job: name }, 'Lock ocupado: otra instancia está corriendo el job');
      return;
    }
    await Promise.race([
      fn(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(`Job "${name}" excedió el timeout de ejecución (${JOB_EXECUTION_TIMEOUT_MS}ms)`),
            ),
          JOB_EXECUTION_TIMEOUT_MS,
        ),
      ),
    ]);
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
