import { moduleLogger } from '../lib/logger.js';
import { deactivateTenant, findExpiredTrials } from './trial-repository.js';

const log = moduleLogger('trial-enforcement');

// Job diario: desactiva los tenants cuyo trial venció.
// Un fallo en un tenant individual se logea y no corta el procesamiento del resto.
export async function runTrialEnforcement(): Promise<void> {
  const expired = await findExpiredTrials();
  log.info({ candidates: expired.length }, 'Trial enforcement iniciado');
  let deactivated = 0;

  for (const tenant of expired) {
    try {
      await deactivateTenant(tenant.id);
      deactivated += 1;
    } catch (err) {
      log.error({ err, tenantId: tenant.id }, 'Error desactivando tenant');
    }
  }

  log.info({ deactivated }, 'Trial enforcement completado');
}
