import { BILLING_RETRY_INTERVAL_DAYS } from './constants.js';
import type { ChargeResult } from './provider.js';

// Máquina de estados del modelo "cobro propio": traduce el resultado de un cobro
// (aprobado / rechazado por motivo / en proceso) en un patch del tenant + la
// acción de dunning. La usan el alta (CIT), el cron (MIT) y el webhook, de forma
// idempotente (los patches fijan valores absolutos).

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Rechazos que indican un problema con la tarjeta: no tiene sentido reintentar a
// ciegas el mismo plástico; hay que pedir cambio de tarjeta.
const CARD_PROBLEM_DETAILS = new Set([
  'cc_rejected_card_disabled',
  'cc_rejected_bad_filled_card_number',
  'cc_rejected_bad_filled_date',
  'cc_rejected_bad_filled_security_code',
  'cc_rejected_bad_filled_other',
  'cc_rejected_max_attempts',
  'cc_rejected_blacklist',
]);

// El cobro ya existía para el período (idempotencia del lado de MP): no hacer nada.
const DUPLICATE_DETAIL = 'cc_rejected_duplicated_payment';

export type DunningKind = 'none' | 'payment_failed' | 'card_problem';

// Campos del tenant que un resultado de cobro puede modificar.
export interface TenantChargePatch {
  plan?: string;
  subscriptionStatus?: string;
  active?: boolean;
  pastDueAt?: Date | null;
  nextChargeAt?: Date | null;
  subscriptionEndsAt?: Date | null;
  billingRetryCount?: number;
  pastDueReminderSentAt?: Date | null;
  pastDueFinalNoticeSentAt?: Date | null;
}

export interface ChargeDecision {
  patch: TenantChargePatch;
  dunning: DunningKind;
}

// Cobro APROBADO (alta o recurrente): activa el acceso y programa el próximo
// período. El próximo cobro es +1 mes desde el fin del período recién pagado (o
// desde hoy si no había ancla, p. ej. recuperación tras past_due). Limpia mora y
// claims de dunning.
export function approvedDecision(now: Date, currentNextChargeAt: Date | null): ChargeDecision {
  const base =
    currentNextChargeAt && currentNextChargeAt.getTime() > now.getTime() ? currentNextChargeAt : now;
  const next = new Date(base);
  next.setMonth(next.getMonth() + 1);
  return {
    patch: {
      plan: 'active',
      subscriptionStatus: 'active',
      active: true,
      pastDueAt: null,
      nextChargeAt: next,
      billingRetryCount: 0,
      pastDueReminderSentAt: null,
      pastDueFinalNoticeSentAt: null,
    },
    dunning: 'none',
  };
}

// Rechazo del PRIMER cobro (alta, sin historial de pago): no se otorga acceso y
// no hay gracia (evita regalar uso con una tarjeta que nunca pagó). El tenant
// queda como estaba (trial/expired); el front pide reintentar u otra tarjeta.
export function initialRejectedDecision(): ChargeDecision {
  return { patch: {}, dunning: 'none' };
}

// Rechazo de un cobro RECURRENTE: entra en gracia y, según el motivo, se
// reintenta (sin fondos, autorización, motivo desconocido) o se pide cambio de
// tarjeta (tarjeta deshabilitada, datos inválidos, máximos intentos).
export function recurringRejectedDecision(
  result: ChargeResult,
  now: Date,
  tenant: { pastDueAt: Date | null; billingRetryCount: number },
): ChargeDecision {
  const detail = result.statusDetail ?? '';

  // Duplicado: MP ya registró un cobro del período → no tocar el estado.
  if (detail === DUPLICATE_DETAIL) {
    return { patch: {}, dunning: 'none' };
  }

  // El timer de gracia corre desde el PRIMER fallo del episodio, no del último.
  const pastDueAt = tenant.pastDueAt ?? now;
  const isCardProblem = CARD_PROBLEM_DETAILS.has(detail);

  return {
    patch: {
      plan: 'past_due',
      subscriptionStatus: 'past_due',
      // El acceso NO se corta todavía: la gracia lo sostiene; past-due-enforcement
      // lo corta al vencer pastDueAt + GRACE_DAYS.
      active: true,
      pastDueAt,
      // Problema de tarjeta → no reintentar a ciegas (nextChargeAt=null): esperar
      // el cambio de tarjeta. Reintentable → reintentar en N días.
      nextChargeAt: isCardProblem
        ? null
        : new Date(now.getTime() + BILLING_RETRY_INTERVAL_DAYS * MS_PER_DAY),
      billingRetryCount: tenant.billingRetryCount + 1,
    },
    dunning: isCardProblem ? 'card_problem' : 'payment_failed',
  };
}
