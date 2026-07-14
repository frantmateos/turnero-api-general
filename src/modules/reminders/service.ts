import { getTenantPool, sql } from '../../db/index.js';
import { config } from '../../config/index.js';
import { REMINDER_TEMPLATES } from '../../lib/whatsapp.js';
import {
  countSentThisMonth,
  getWhatsappReminderSettings,
} from '../../jobs/whatsapp-reminder.repository.js';
import * as repo from './repository.js';

const TZ = 'America/Argentina/Buenos_Aires';
const DEFAULT_RANGE_DAYS = 30;
const DEFAULT_PAGE_SIZE = 20;

// en-CA formatea YYYY-MM-DD; el rango se calcula en día calendario argentino
// para que coincida con los ::date de las queries (pool con timezone ART).
function localDate(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
}

function resolveRange(from?: string, to?: string): { from: string; to: string } {
  const now = new Date();
  return {
    from: from ?? localDate(new Date(now.getTime() - DEFAULT_RANGE_DAYS * 24 * 60 * 60 * 1000)),
    to: to ?? localDate(now),
  };
}

export async function getStats(schemaName: string, from?: string, to?: string) {
  const range = resolveRange(from, to);
  const { client } = getTenantPool(schemaName);
  const stats = await repo.getStats(client, range.from, range.to);
  return {
    ...stats,
    pending: Math.max(0, stats.sent - stats.confirmed - stats.declined - stats.failed),
    confirmationRate: stats.sent > 0 ? stats.confirmed / stats.sent : 0,
  };
}

// Primer día del mes SIGUIENTE en hora Argentina (YYYY-MM-01): cuándo se
// renueva el cupo mensual. Se muestra en el contador de la página Recordatorios.
function firstOfNextMonthArt(): string {
  const [y, m] = localDate(new Date()).split('-').map(Number);
  const nextMonth = m === 12 ? 1 : (m ?? 1) + 1;
  const nextYear = m === 12 ? (y ?? 0) + 1 : y ?? 0;
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
}

// Uso del cupo mensual del tenant: enviados en el mes calendario en curso vs.
// el límite (override propio o el default de plataforma).
export async function getUsage(schemaName: string) {
  const { client } = getTenantPool(schemaName);
  const [monthlySent, settings] = await Promise.all([
    countSentThisMonth(sql, schemaName),
    getWhatsappReminderSettings(client),
  ]);
  const monthlyLimit = settings.monthlyLimitOverride ?? config.whatsappMonthlyLimit;
  return {
    monthlySent,
    monthlyLimit,
    remaining: Math.max(0, monthlyLimit - monthlySent),
    resetsAt: firstOfNextMonthArt(),
  };
}

export async function listMessages(
  schemaName: string,
  query: { from?: string; to?: string; page?: number; pageSize?: number },
) {
  const range = resolveRange(query.from, query.to);
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
  const { client } = getTenantPool(schemaName);
  const { items, total } = await repo.listMessages(client, { ...range, page, pageSize });
  return { items, total, page, pageSize };
}

// Las plantillas son de la plataforma (aprobadas en Meta): la clínica solo
// elige cuál usar; el preview y los botones se muestran en la configuración.
export function listTemplates() {
  return Object.values(REMINDER_TEMPLATES).map(
    ({ key, preview, buttons, requiresCancellationCutoff, requiresContactPhone }) => ({
      key,
      preview,
      buttons,
      requiresCancellationCutoff: requiresCancellationCutoff ?? false,
      requiresContactPhone: requiresContactPhone ?? false,
    }),
  );
}
