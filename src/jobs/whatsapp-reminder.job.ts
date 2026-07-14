import { eq } from 'drizzle-orm';
import { db, getTenantPool, sql } from '../db/index.js';
import { tenants } from '../db/global/schema.js';
import { config } from '../config/index.js';
import { moduleLogger } from '../lib/logger.js';
import { normalizePhoneForWhatsApp } from '../lib/phone.js';
import {
  isWhatsAppConfigured,
  resolveTemplate,
  sendAppointmentReminder,
  WhatsAppSendError,
} from '../lib/whatsapp.js';
import {
  claimReminder,
  countSentToday,
  countSentThisMonth,
  deleteClaim,
  findCandidateAppointments,
  findExistingOffsets,
  getWhatsappReminderSettings,
  insertSkippedMarkers,
  markFailed,
  markSent,
  registerSentMessage,
  type CandidateAppointment,
  type WhatsappReminderSettings,
} from './whatsapp-reminder.repository.js';

const log = moduleLogger('whatsapp-reminder');
const SEND_BATCH_SIZE = 5;
const TENANT_CONCURRENCY = 8; // evita abrir un pool por tenant en simultáneo
// Tolerancia para considerar "vencido" un offset: más que el intervalo del
// cron (10 min) para absorber una corrida perdida, pero acotada — un turno
// cargado con menos anticipación que el offset elegido no dispara igual
// (se pierde esa ventana en silencio, no se manda tarde con la etiqueta
// equivocada).
const DUE_WINDOW_MS = 30 * 60_000;

// Señal interna: se agotó el cupo diario del tier de Meta. Corta la corrida
// completa (no solo el tenant): lo pendiente queda sin claim y lo retoman las
// corridas siguientes cuando haya cupo o al día siguiente.
class DailyLimitReached extends Error {
  constructor() {
    super('Límite diario de WhatsApp alcanzado');
  }
}

interface ReminderWork {
  appt: CandidateAppointment;
  /** Offset que dispara ahora: el más chico ya vencido sin fila previa. */
  targetOffset: number;
  /** Offsets mayores también vencidos: se marcan skipped, nunca disparan. */
  skipOffsets: number[];
}

// Motor de recordatorios por WhatsApp. Corre cada 10 minutos: para cada tenant
// habilitado busca turnos cuyo momento de recordatorio (datetime - offset) ya
// pasó y todavía no tienen mensaje. Mismo patrón que el job de email: iteración
// de tenants por tandas + claim atómico antes de enviar.
export async function runWhatsappReminder(): Promise<void> {
  if (!isWhatsAppConfigured()) {
    // warn y no silencio: sin esto, un token faltante en prod pasaría
    // desapercibido (el motor "corre" pero nunca envía nada).
    log.warn('WhatsApp sin configurar (WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID): motor apagado');
    return;
  }

  const activeTenants = await db
    .select({ schemaName: tenants.schemaName })
    .from(tenants)
    .where(eq(tenants.active, true));

  log.info({ tenants: activeTenants.length }, 'Motor de recordatorios WhatsApp iniciado');
  let totalSent = 0;
  let enabledTenants = 0;
  let limitReached = false;

  outer: for (let i = 0; i < activeTenants.length; i += TENANT_CONCURRENCY) {
    const batch = activeTenants.slice(i, i + TENANT_CONCURRENCY);
    const results = await Promise.allSettled(batch.map((t) => processTenant(t.schemaName)));
    for (const [idx, r] of results.entries()) {
      if (r.status === 'fulfilled') {
        if (r.value >= 0) totalSent += r.value;
        if (r.value !== TENANT_DISABLED) enabledTenants += 1;
      } else if (r.reason instanceof DailyLimitReached) {
        limitReached = true;
        break outer;
      } else {
        log.error({ err: r.reason, schema: batch[idx]?.schemaName }, 'Error en tenant');
      }
    }
  }

  if (limitReached) {
    log.warn(
      { sent: totalSent, limit: config.whatsappDailyLimit },
      'Cupo diario de WhatsApp agotado: lo pendiente se retoma en la próxima corrida con cupo',
    );
  } else {
    // Siempre se logea el cierre: "0 enviados con 0 tenants habilitados" es un
    // diagnóstico, no ruido (ej.: nadie activó el toggle todavía).
    log.info(
      { sent: totalSent, enabledTenants },
      'Motor de recordatorios WhatsApp completado',
    );
  }
}

// Sentinela: distingue "tenant deshabilitado" de "habilitado con 0 envíos"
// para el contador del log de cierre.
const TENANT_DISABLED = -1;

async function processTenant(schemaName: string): Promise<number> {
  const { client } = getTenantPool(schemaName);

  const settings = await getWhatsappReminderSettings(client);
  if (!settings.enabled || settings.offsets.length === 0) return TENANT_DISABLED;

  const candidates = await findCandidateAppointments(client, Math.max(...settings.offsets));
  if (candidates.length === 0) return 0;

  const existing = await findExistingOffsets(client, candidates.map((c) => c.id));
  const work = planWork(candidates, settings.offsets, existing);
  if (work.length === 0) return 0;

  // Cupo mensual del tenant (lo que incluye su plan). Al agotarse se pausan los
  // envíos de ESTE tenant hasta el mes que viene (no corta la corrida global,
  // distinto de DailyLimitReached). Si el cupo alcanza para algunos pero no
  // todos los turnos due, se envían los más próximos y el resto se difiere.
  const monthlyLimit = settings.monthlyLimitOverride ?? config.whatsappMonthlyLimit;
  const sentThisMonth = await countSentThisMonth(sql, schemaName);
  const remaining = monthlyLimit - sentThisMonth;
  if (remaining <= 0) {
    log.info(
      { schema: schemaName, sentThisMonth, monthlyLimit },
      'Cupo mensual de WhatsApp agotado: se pausan los envíos del tenant',
    );
    return 0;
  }
  const quotaWork = work.length > remaining ? work.slice(0, remaining) : work;
  if (quotaWork.length < work.length) {
    log.info(
      { schema: schemaName, deferred: work.length - quotaWork.length, remaining },
      'Cupo mensual insuficiente para todos los turnos due: se difieren algunos',
    );
  }

  let sent = 0;
  for (let i = 0; i < quotaWork.length; i += SEND_BATCH_SIZE) {
    const batch = quotaWork.slice(i, i + SEND_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map((w) => sendOne(schemaName, client, settings, w)),
    );
    for (const [idx, r] of results.entries()) {
      if (r.status === 'fulfilled') {
        if (r.value) sent += 1;
      } else if (r.reason instanceof DailyLimitReached) {
        throw r.reason; // corta el tenant y la corrida completa
      } else {
        log.error(
          { err: r.reason, appointment: batch[idx]?.appt.id, schema: schemaName },
          'Error enviando recordatorio',
        );
      }
    }
  }

  if (sent > 0) log.info({ schema: schemaName, sent }, 'Recordatorios enviados');
  return sent;
}

// Decide qué mensaje corresponde a cada turno: el offset MÁS CHICO ya vencido
// (dentro de DUE_WINDOW_MS desde su punto de disparo) y sin fila previa. Los
// offsets mayores también vencidos y sin fila se marcan como skipped para que
// nunca disparen — cubre reservas de último momento sin mandar duplicados.
// Un offset cuya ventana ya pasó (turno cargado tarde) no vuelve a estar due
// más adelante: `target` es fijo respecto al turno y `now` solo avanza.
function planWork(
  candidates: CandidateAppointment[],
  offsets: number[],
  existing: Map<string, Set<number>>,
): ReminderWork[] {
  const now = Date.now();
  const work: ReminderWork[] = [];
  for (const appt of candidates) {
    const apptTime = new Date(appt.datetime).getTime();
    const claimed = existing.get(appt.id) ?? new Set<number>();
    const duePending = offsets
      .filter((o) => {
        const target = apptTime - o * 3_600_000;
        return now >= target && now < target + DUE_WINDOW_MS && !claimed.has(o);
      })
      .sort((a, b) => a - b);
    if (duePending.length === 0) continue;
    work.push({ appt, targetOffset: duePending[0]!, skipOffsets: duePending.slice(1) });
  }
  return work;
}

// client: Sql del pool del tenant (ver getTenantPool)
type TenantSql = ReturnType<typeof getTenantPool>['client'];

async function sendOne(
  schemaName: string,
  client: TenantSql,
  settings: WhatsappReminderSettings,
  { appt, targetOffset, skipOffsets }: ReminderWork,
): Promise<boolean> {
  // Guarda: si la plantilla elegida requiere teléfono de contacto y el tenant no
  // lo cargó (ej. lo tenía seleccionado desde antes de esta feature), no se envía
  // ni se reclama nada: se retoma solo apenas configuren el número. Evita el error
  // permanente 132000 de Meta por parámetro faltante.
  if (resolveTemplate(settings.templateKey).requiresContactPhone && !settings.contactPhone) {
    log.warn(
      { schema: schemaName, appointment: appt.id, template: settings.templateKey },
      'Plantilla requiere teléfono de contacto pero no está configurado: se omite el envío',
    );
    return false;
  }

  if (skipOffsets.length > 0) {
    await insertSkippedMarkers(client, appt.id, skipOffsets, settings.templateKey, appt.phone);
  }

  const phone = normalizePhoneForWhatsApp(appt.phone, settings.countryCode);
  if (!phone) {
    // Teléfono inutilizable: claim como fallido definitivo (queda visible en
    // las estadísticas en vez de reintentarse a ciegas cada 10 minutos).
    const id = await claimReminder(client, {
      appointmentId: appt.id,
      offsetHours: targetOffset,
      templateKey: settings.templateKey,
      phone: appt.phone,
      status: 'failed',
    });
    if (id) log.warn({ appointment: appt.id, schema: schemaName }, 'Teléfono no normalizable');
    return false;
  }

  if ((await countSentToday(sql)) >= config.whatsappDailyLimit) {
    throw new DailyLimitReached();
  }

  const claimId = await claimReminder(client, {
    appointmentId: appt.id,
    offsetHours: targetOffset,
    templateKey: settings.templateKey,
    phone,
    status: 'sent',
  });
  if (!claimId) return false; // otra corrida lo tomó

  try {
    const wamid = await sendAppointmentReminder(
      phone,
      settings.templateKey,
      {
        patientName: appt.clientFirstName,
        clinicName: settings.clinicName,
        when: new Date(appt.datetime),
        treatmentName: appt.treatmentName,
        cancellationCutoff: settings.cancellationCutoff,
        contactPhone: settings.contactPhone,
      },
      { tenantSchema: schemaName, appointmentId: appt.id },
    );
    await markSent(client, claimId, wamid);
    // Sin fila en el índice global el webhook no puede rutear los estados de
    // este mensaje: error real pero no amerita revertir un envío ya hecho.
    await registerSentMessage(sql, wamid, schemaName).catch((err) =>
      log.error({ err, wamid }, 'No se pudo indexar el mensaje enviado'),
    );
    return true;
  } catch (err) {
    if (err instanceof WhatsAppSendError && err.permanent) {
      // Número sin WhatsApp o plantilla rota: no reintentar en vano.
      await markFailed(client, claimId, err.code ?? null);
      log.warn(
        { appointment: appt.id, schema: schemaName, code: err.code },
        'Recordatorio fallido definitivo',
      );
      return false;
    }
    await deleteClaim(client, claimId).catch((delErr) =>
      log.error({ err: delErr, id: claimId }, 'Error revirtiendo claim'),
    );
    throw err;
  }
}
