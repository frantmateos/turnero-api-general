import { sendTrialExpiringEmail } from '../lib/email.js';
import {
  findOwnerContact,
  findTrialsExpiringSoon,
  markReminderSent,
} from './trial-repository.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Job diario: avisa por email a los tenants cuyo trial vence en <= 3 días.
// Solo se envía una vez (trial_reminder_sent_at). Si el email falla NO se marca
// como enviado, para reintentar al día siguiente.
export async function runTrialReminder(): Promise<void> {
  const soon = await findTrialsExpiringSoon();
  let sent = 0;

  for (const tenant of soon) {
    try {
      const owner = await findOwnerContact(tenant.id);
      if (!owner) {
        console.error(`[trial-reminder] Tenant ${tenant.id} sin usuario owner, se omite`);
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
      console.error(`[trial-reminder] Error avisando a tenant ${tenant.id}:`, err);
    }
  }

  console.log(`[trial-reminder] ${sent} aviso(s) de vencimiento enviados`);
}
