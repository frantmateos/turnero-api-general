import { moduleLogger } from '../lib/logger.js';
import { sendTrialExpiringEmail } from '../lib/email.js';
import {
  findOwnerContact,
  findTrialsExpiringSoon,
  markReminderSent,
} from './trial-repository.js';

const log = moduleLogger('trial-reminder');
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Job diario: avisa por email a los tenants cuyo trial vence en <= 3 días.
// Solo se envía una vez (trial_reminder_sent_at). Si el email falla NO se marca
// como enviado, para reintentar al día siguiente.
export async function runTrialReminder(): Promise<void> {
  const soon = await findTrialsExpiringSoon();
  log.info({ candidates: soon.length }, 'Trial reminder iniciado');
  let sent = 0;

  for (const tenant of soon) {
    try {
      const owner = await findOwnerContact(tenant.id);
      if (!owner) {
        log.warn({ tenantId: tenant.id }, 'Tenant sin usuario owner: se omite');
        continue;
      }
      if (!tenant.trialEndsAt) continue;

      const daysRemaining = Math.max(
        1,
        Math.ceil((tenant.trialEndsAt.getTime() - Date.now()) / MS_PER_DAY),
      );

      await sendTrialExpiringEmail(owner.email, owner.firstName, daysRemaining);
      await markReminderSent(tenant.id);
      sent += 1;
    } catch (err) {
      log.error({ err, tenantId: tenant.id }, 'Error avisando a tenant');
    }
  }

  log.info({ sent }, 'Trial reminder completado');
}
