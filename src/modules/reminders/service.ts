import { getTenantPool } from '../../db/index.js';
import { REMINDER_TEMPLATES } from '../../lib/whatsapp.js';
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
  return Object.values(REMINDER_TEMPLATES).map(({ key, preview, buttons }) => ({
    key,
    preview,
    buttons,
  }));
}
