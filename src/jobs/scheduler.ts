import cron, { type ScheduledTask } from 'node-cron';
import { runTrialEnforcement } from './trial-enforcement.job.js';
import { runTrialReminder } from './trial-reminder.job.js';
import { runPastDueEnforcement } from './past-due-enforcement.job.js';

const TIMEZONE = 'America/Argentina/Buenos_Aires';
const DAILY_AT_MIDNIGHT = '0 0 * * *'; // 00:00 hora Argentina (inicio del día)

// Programa los jobs diarios. Devuelve los handles para poder detenerlos
// en un eventual shutdown. El .catch a nivel job evita unhandled rejections.
export function registerJobs(): ScheduledTask[] {
  const enforcement = cron.schedule(
    DAILY_AT_MIDNIGHT,
    () => {
      void runTrialEnforcement().catch((err) =>
        console.error('[trial-enforcement] Job falló:', err),
      );
    },
    { timezone: TIMEZONE, name: 'trial-enforcement' },
  );

  const reminder = cron.schedule(
    DAILY_AT_MIDNIGHT,
    () => {
      void runTrialReminder().catch((err) => console.error('[trial-reminder] Job falló:', err));
    },
    { timezone: TIMEZONE, name: 'trial-reminder' },
  );

  const pastDue = cron.schedule(
    DAILY_AT_MIDNIGHT,
    () => {
      void runPastDueEnforcement().catch((err) =>
        console.error('[past-due-enforcement] Job falló:', err),
      );
    },
    { timezone: TIMEZONE, name: 'past-due-enforcement' },
  );

  console.log('[scheduler] Jobs registrados (00:00 ART, diario)');
  return [enforcement, reminder, pastDue];
}
