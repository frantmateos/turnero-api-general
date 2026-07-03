import { moduleLogger } from '../lib/logger.js';
import { sendPaymentFinalNoticeEmail } from '../lib/email.js';
import { GRACE_DAYS } from '../modules/billing/constants.js';
import {
  claimFinalNotice,
  findPastDueNearGraceEndWithOwner,
  unclaimFinalNotice,
} from './dunning-repository.js';

const log = moduleLogger('past-due-reminder');
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SEND_BATCH_SIZE = 5; // respeta el rate limit de Resend sin serializar todo

// Job diario: envía el "último aviso" a los tenants en past_due cuya gracia está
// por vencer y que aún no recibieron ese aviso. El claim (claimFinalNotice) es
// condicional y atómico para que dos corridas no dupliquen; si el envío falla se
// revierte el claim y se reintenta al día siguiente.
export async function runPastDueReminder(): Promise<void> {
  const candidates = await findPastDueNearGraceEndWithOwner();
  log.info({ candidates: candidates.length }, 'Past-due reminder iniciado');
  let sent = 0;

  for (let i = 0; i < candidates.length; i += SEND_BATCH_SIZE) {
    const batch = candidates.slice(i, i + SEND_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map(async (tenant) => {
        if (!tenant.pastDueAt) return false;
        if (!(await claimFinalNotice(tenant.id))) return false;

        const deadlineAt = new Date(tenant.pastDueAt.getTime() + GRACE_DAYS * MS_PER_DAY);
        try {
          await sendPaymentFinalNoticeEmail(tenant.email, tenant.firstName, tenant.id, deadlineAt);
        } catch (err) {
          await unclaimFinalNotice(tenant.id).catch((unclaimErr) =>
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

  log.info({ sent }, 'Past-due reminder completado');
}
