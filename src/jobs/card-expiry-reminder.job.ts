import { moduleLogger } from '../lib/logger.js';
import { sendCardExpiryReminderEmail } from '../lib/email.js';
import {
  claimExpiryNotice,
  findActiveWithCardExpiringWithOwner,
  unclaimExpiryNotice,
} from './dunning-repository.js';

const log = moduleLogger('card-expiry-reminder');
const SEND_BATCH_SIZE = 5; // respeta el rate limit de Resend sin serializar todo

// Job diario: avisa a los tenants con suscripción activa cuya tarjeta vence
// este mes o el próximo (o ya venció), antes de que el débito falle y caigan en
// past_due. El claim (expiry_notified_at) es condicional y atómico para no
// duplicar entre corridas; el upsert de la tarjeta lo resetea cuando cambia el
// vencimiento, así cada tarjeta nueva tiene su propio ciclo de aviso.
export async function runCardExpiryReminder(): Promise<void> {
  const candidates = await findActiveWithCardExpiringWithOwner();
  log.info({ candidates: candidates.length }, 'Card-expiry reminder iniciado');
  let sent = 0;

  for (let i = 0; i < candidates.length; i += SEND_BATCH_SIZE) {
    const batch = candidates.slice(i, i + SEND_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map(async (tenant) => {
        if (!(await claimExpiryNotice(tenant.id))) return false;
        try {
          await sendCardExpiryReminderEmail(tenant.email, tenant.firstName, tenant.id, {
            brand: tenant.brand,
            lastFour: tenant.lastFour,
            expMonth: tenant.expMonth,
            expYear: tenant.expYear,
          });
        } catch (err) {
          await unclaimExpiryNotice(tenant.id).catch((unclaimErr) =>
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

  log.info({ sent }, 'Card-expiry reminder completado');
}
