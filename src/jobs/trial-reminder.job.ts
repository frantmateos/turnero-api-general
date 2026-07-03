import { moduleLogger } from '../lib/logger.js';
import { sendTrialExpiringEmail } from '../lib/email.js';
import {
  claimReminder,
  findTrialsExpiringSoonWithOwner,
  unclaimReminder,
} from './trial-repository.js';

const log = moduleLogger('trial-reminder');
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SEND_BATCH_SIZE = 5; // respeta el rate limit de Resend sin serializar todo

// Job diario: avisa por email a los tenants cuyo trial vence en <= 3 días.
// El envío se reclama primero (claimReminder, condicional y atómico) para que
// dos corridas concurrentes no dupliquen el email; si el envío falla se
// revierte el claim para reintentar al día siguiente.
export async function runTrialReminder(): Promise<void> {
  const soon = await findTrialsExpiringSoonWithOwner();
  log.info({ candidates: soon.length }, 'Trial reminder iniciado');
  let sent = 0;

  for (let i = 0; i < soon.length; i += SEND_BATCH_SIZE) {
    const batch = soon.slice(i, i + SEND_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map(async (tenant) => {
        if (!tenant.trialEndsAt) return false;
        if (!(await claimReminder(tenant.id))) return false;

        const daysRemaining = Math.max(
          1,
          Math.ceil((tenant.trialEndsAt.getTime() - Date.now()) / MS_PER_DAY),
        );

        try {
          await sendTrialExpiringEmail(tenant.email, tenant.firstName, daysRemaining);
        } catch (err) {
          await unclaimReminder(tenant.id).catch((unclaimErr) =>
            log.error({ err: unclaimErr, tenantId: tenant.id }, 'Error revirtiendo claim'),
          );
          throw err;
        }
        return true;
      }),
    );

    results.forEach((result, idx) => {
      if (result.status === 'fulfilled') {
        if (result.value) sent += 1;
      } else {
        log.error({ err: result.reason, tenantId: batch[idx]?.id }, 'Error avisando a tenant');
      }
    });
  }

  log.info({ sent }, 'Trial reminder completado');
}
