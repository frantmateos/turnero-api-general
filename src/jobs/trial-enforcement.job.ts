import { deactivateTenant, findExpiredTrials } from './trial-repository.js';

// Job diario: desactiva los tenants cuyo trial venció.
// Un fallo en un tenant individual se logea y no corta el procesamiento del resto.
export async function runTrialEnforcement(): Promise<void> {
  const expired = await findExpiredTrials();
  let deactivated = 0;

  for (const tenant of expired) {
    try {
      await deactivateTenant(tenant.id);
      deactivated += 1;
    } catch (err) {
      console.error(`[trial-enforcement] Error desactivando tenant ${tenant.id}:`, err);
    }
  }

  console.log(`[trial-enforcement] ${deactivated} tenant(s) desactivados`);
}
