import { moduleLogger } from '../lib/logger.js';
import { deactivateExpiredTrials } from './trial-repository.js';

const log = moduleLogger('trial-enforcement');

// Job diario: desactiva los tenants cuyo trial venció, en un solo UPDATE.
export async function runTrialEnforcement(): Promise<void> {
  const deactivated = await deactivateExpiredTrials();
  log.info({ deactivated: deactivated.length }, 'Trial enforcement completado');
}
