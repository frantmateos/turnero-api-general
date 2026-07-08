import { moduleLogger } from '../lib/logger.js';
import { findDueForCharge } from '../modules/billing/repository.js';
import { chargeDueTenant } from '../modules/billing/payments-service.js';

const log = moduleLogger('billing-charge');
// Acota los cobros concurrentes contra la API de MP por corrida.
const CONCURRENCY = 4;

// Job diario del modelo "cobro propio": cobra a los tenants cuyo próximo cobro
// venció (alta ya activada + tarjeta guardada). Cada cobro aplica la máquina de
// estados (aprobado → extiende; rechazado → past_due/gracia/dunning o pide cambio
// de tarjeta). Idempotente por `billing_charges`. Corre bajo advisory lock.
export async function runBillingCharge(): Promise<void> {
  const now = new Date();
  const due = await findDueForCharge(now);
  log.info({ due: due.length }, 'Cobro recurrente iniciado');

  for (let i = 0; i < due.length; i += CONCURRENCY) {
    const batch = due.slice(i, i + CONCURRENCY);
    await Promise.allSettled(batch.map((tenant) => chargeDueTenant(tenant, log)));
  }

  log.info({ processed: due.length }, 'Cobro recurrente completado');
}
