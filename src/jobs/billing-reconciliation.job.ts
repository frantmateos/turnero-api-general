import { and, eq, isNotNull, or } from 'drizzle-orm';
import { db } from '../db/index.js';
import { tenants } from '../db/global/schema.js';
import { invalidateTenantCache } from '../lib/tenant.js';
import { moduleLogger } from '../lib/logger.js';
import {
  getSubscription,
  cancelSubscription,
  type MpPreapproval,
} from '../modules/billing/mp.client.js';
import {
  setSubscriptionActive,
  clearPendingReplacement,
  resetAbandonedNewPending,
} from '../modules/billing/repository.js';

const log = moduleLogger('billing-reconciliation');

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
// Damos tiempo al flujo normal (checkout + webhook) antes de que el cron toque
// una pending: 48 h cubre de sobra la ventana de confirmación de MP.
const RECONCILE_PENDING_AFTER_MS = 48 * MS_PER_HOUR;
// Tras esto damos la pending por abandonada y liberamos el estado para reintentar.
const ABANDON_PENDING_AFTER_MS = 7 * MS_PER_DAY;
// Concurrencia de llamadas a MP: acota la presión sobre su API por corrida.
const CONCURRENCY = 5;

// El id de la pending en curso: en un reemplazo vive en mp_pending_subscription_id;
// en un alta nueva, en mp_subscription_id con subscription_status='pending'.
function pendingIdOf(t: {
  mpSubscriptionId: string | null;
  mpPendingSubscriptionId: string | null;
  subscriptionStatus: string | null;
}): { id: string; kind: 'replacement' | 'new' } | null {
  if (t.mpPendingSubscriptionId) return { id: t.mpPendingSubscriptionId, kind: 'replacement' };
  if (t.subscriptionStatus === 'pending' && t.mpSubscriptionId) {
    return { id: t.mpSubscriptionId, kind: 'new' };
  }
  return null;
}

async function forEachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += limit) {
    await Promise.allSettled(items.slice(i, i + limit).map(fn));
  }
}

// Promociona una pending ya autorizada (el webhook `authorized` se perdió) y
// cancela la vieja si era un reemplazo. Mismo efecto que la promoción del webhook.
async function promote(
  tenant: { id: string; mpSubscriptionId: string | null },
  pendingId: string,
  kind: 'replacement' | 'new',
): Promise<void> {
  const oldId = kind === 'replacement' ? tenant.mpSubscriptionId : null;
  await setSubscriptionActive(tenant.id, pendingId);
  if (oldId && oldId !== pendingId) {
    await cancelSubscription(oldId).catch((err) =>
      log.warn({ err, tenantId: tenant.id, oldId }, 'No se pudo cancelar la suscripción anterior tras promover'),
    );
  }
  log.info({ tenantId: tenant.id, subscriptionId: pendingId }, 'Pending promovida por conciliación (webhook perdido)');
}

// 1) Sincroniza pendings en vuelo cuyo webhook `authorized`/`cancelled` se pudo
//    haber perdido, y abandona las que llevan demasiado sin resolverse.
async function reconcilePendings(now: number): Promise<{ promoted: number; abandoned: number }> {
  const rows = await db
    .select({
      id: tenants.id,
      mpSubscriptionId: tenants.mpSubscriptionId,
      mpPendingSubscriptionId: tenants.mpPendingSubscriptionId,
      mpPendingCreatedAt: tenants.mpPendingCreatedAt,
      subscriptionStatus: tenants.subscriptionStatus,
    })
    .from(tenants)
    .where(or(eq(tenants.subscriptionStatus, 'pending'), isNotNull(tenants.mpPendingSubscriptionId)));

  let promoted = 0;
  let abandoned = 0;

  await forEachLimited(rows, CONCURRENCY, async (tenant) => {
    const pending = pendingIdOf(tenant);
    if (!pending) return;

    // Antigüedad de la pending: si no tenemos fecha, la tratamos como vieja.
    const ageMs = tenant.mpPendingCreatedAt ? now - tenant.mpPendingCreatedAt.getTime() : Infinity;
    if (ageMs < RECONCILE_PENDING_AFTER_MS) return;

    const sub = await getSubscription(pending.id).catch((err) => {
      log.warn({ err, tenantId: tenant.id, subscriptionId: pending.id }, 'No se pudo consultar la pending en MP');
      return null as MpPreapproval | null;
    });
    if (!sub) return;

    if (sub.status === 'authorized') {
      await promote(tenant, pending.id, pending.kind);
      promoted += 1;
      return;
    }

    if (sub.status === 'cancelled' || ageMs > ABANDON_PENDING_AFTER_MS) {
      // Cancelada en MP, o abandonada hace demasiado: liberamos el estado para
      // que el tenant pueda reintentar. No tocamos el acceso vigente en un
      // reemplazo (solo se limpia la pending en vuelo).
      if (pending.kind === 'replacement') await clearPendingReplacement(tenant.id);
      else await resetAbandonedNewPending(tenant.id);
      abandoned += 1;
      log.info(
        { tenantId: tenant.id, subscriptionId: pending.id, mpStatus: sub.status },
        'Pending liberada por conciliación (cancelada o abandonada)',
      );
    }
    // sub.status === 'pending' y dentro de plazo: sin cambios, seguimos esperando.
  });

  return { promoted, abandoned };
}

// 2) Recupera suscripciones vigentes que en MP figuran cancelled/paused y cuyo
//    webhook se perdió: el tenant sigue `active` localmente pero no debería.
async function reconcileActive(): Promise<{ synced: number }> {
  const rows = await db
    .select({ id: tenants.id, mpSubscriptionId: tenants.mpSubscriptionId })
    .from(tenants)
    .where(and(eq(tenants.subscriptionStatus, 'active'), isNotNull(tenants.mpSubscriptionId)));

  let synced = 0;

  await forEachLimited(rows, CONCURRENCY, async (tenant) => {
    const sub = await getSubscription(tenant.mpSubscriptionId!).catch(() => null);
    if (!sub) return;

    if (sub.status === 'cancelled') {
      await db
        .update(tenants)
        .set({ plan: 'canceled', subscriptionStatus: 'canceled', active: false })
        .where(eq(tenants.id, tenant.id));
      invalidateTenantCache(tenant.id);
      synced += 1;
      log.info({ tenantId: tenant.id }, 'Suscripción cancelada en MP sincronizada por conciliación');
    } else if (sub.status === 'paused') {
      await db
        .update(tenants)
        .set({ plan: 'paused', subscriptionStatus: 'paused', active: false })
        .where(eq(tenants.id, tenant.id));
      invalidateTenantCache(tenant.id);
      synced += 1;
      log.info({ tenantId: tenant.id }, 'Suscripción pausada en MP sincronizada por conciliación');
    }
  });

  return { synced };
}

// Job diario de conciliación con MercadoPago. Cubre los huecos del webhook:
// pendings que se autorizaron sin que nos llegara el evento, pendings
// abandonadas, y suscripciones vigentes que MP canceló/pausó sin avisarnos.
// Corre bajo advisory lock (ver scheduler) para no duplicar entre instancias.
export async function runBillingReconciliation(): Promise<void> {
  const now = Date.now();
  const pendings = await reconcilePendings(now);
  const active = await reconcileActive();
  log.info(
    { promoted: pendings.promoted, abandoned: pendings.abandoned, synced: active.synced },
    'Conciliación de billing completada',
  );
}
