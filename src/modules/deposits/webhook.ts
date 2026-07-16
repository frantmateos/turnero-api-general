import * as nodeCrypto from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { config, isProd } from '../../config/index.js';
import { db, getTenantDb } from '../../db/index.js';
import { tenants, mpWebhookEvents } from '../../db/global/schema.js';
import * as repo from './repository.js';
import { reconcilePayment } from './service.js';

// --- Firma (idéntico esquema manifest-based que el webhook de billing, pero con
// el secret del webhook de la app Connect) ---

function parseSignature(header: string | undefined): { ts: string; v1: string } | null {
  if (!header) return null;
  const parts = header.split(',').reduce<Record<string, string>>((acc, kv) => {
    const [k, v] = kv.split('=');
    if (k && v) acc[k.trim()] = v.trim();
    return acc;
  }, {});
  if (!parts.ts || !parts.v1) return null;
  return { ts: parts.ts, v1: parts.v1 };
}

const SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;

function isFreshTimestamp(ts: string): boolean {
  const num = Number(ts);
  if (!Number.isFinite(num)) return false;
  const tsMs = num > 1e12 ? num : num * 1000;
  return Math.abs(Date.now() - tsMs) <= SIGNATURE_MAX_AGE_MS;
}

function isValidSignature(req: FastifyRequest, dataId: string | undefined, log: FastifyBaseLogger): boolean {
  const secret = config.mpDepositsWebhookSecret;
  if (!secret) {
    if (isProd) {
      log.error('MP_DEPOSITS_WEBHOOK_SECRET ausente en producción: evento rechazado');
      return false;
    }
    log.warn('MP_DEPOSITS_WEBHOOK_SECRET ausente (dev): verificación de firma omitida');
    return true;
  }
  const sig = parseSignature(req.headers['x-signature'] as string | undefined);
  if (!sig) return false;
  const requestId = (req.headers['x-request-id'] as string | undefined) ?? '';
  const manifest = `id:${dataId ?? ''};request-id:${requestId};ts:${sig.ts};`;
  const expected = nodeCrypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(sig.v1);
  if (a.length !== b.length || !nodeCrypto.timingSafeEqual(a, b)) return false;
  if (!isFreshTimestamp(sig.ts)) {
    log.warn({ ts: sig.ts }, 'Firma válida pero ts fuera de ventana: posible replay');
    return false;
  }
  return true;
}

// --- Dedupe/auditoría en mp_webhook_events (mismo patrón que billing) ---

function isUniqueViolation(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur != null; depth += 1) {
    if (typeof cur === 'object' && 'code' in cur && (cur as { code?: unknown }).code === '23505') return true;
    cur = typeof cur === 'object' && 'cause' in cur ? (cur as { cause?: unknown }).cause : undefined;
  }
  return false;
}

async function recordEvent(input: {
  mpEventId: string | null;
  topic: string | undefined;
  resourceId: string | undefined;
  signatureValid: boolean;
  payload: unknown;
  processingStatus: string;
}): Promise<string | 'DUPLICATE'> {
  try {
    const [row] = await db
      .insert(mpWebhookEvents)
      .values({
        // Prefijo 'deposit:' en el topic para no colisionar con el dedupe del
        // webhook de billing (mismo payment id podría existir en ambos mundos).
        mpEventId: input.signatureValid ? input.mpEventId : null,
        topic: input.topic ? `deposit:${input.topic}` : 'deposit:unknown',
        resourceId: input.resourceId ?? null,
        signatureValid: input.signatureValid,
        payload: input.payload,
        processingStatus: input.processingStatus,
      })
      .returning({ id: mpWebhookEvents.id });
    return row!.id;
  } catch (err) {
    if (isUniqueViolation(err)) return 'DUPLICATE';
    throw err;
  }
}

async function markEvent(rowId: string, status: 'processed' | 'ignored', errorDetail?: string): Promise<void> {
  await db
    .update(mpWebhookEvents)
    .set({ processingStatus: status, errorDetail: errorDetail ?? null })
    .where(eq(mpWebhookEvents.id, rowId))
    .catch(() => {});
}

async function releaseEvent(rowId: string, errorDetail: string): Promise<void> {
  await db
    .update(mpWebhookEvents)
    .set({ processingStatus: 'failed', errorDetail, mpEventId: null })
    .where(eq(mpWebhookEvents.id, rowId))
    .catch(() => {});
}

interface WebhookBody {
  id?: string | number;
  type?: string;
  data?: { id?: string };
}

async function handleWebhook(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const log = req.log.child({ module: 'mp-deposits-webhook' });
  const query = req.query as Record<string, string | undefined>;
  const body = (req.body ?? {}) as WebhookBody;
  const isIpn = query['topic'] != null;
  const topic = isIpn ? query['topic'] : body.type ?? query['type'];
  const dataId = isIpn ? query['id'] : query['data.id'] ?? body.data?.id;
  const mpEventId = body.id != null ? String(body.id) : isIpn ? null : query['id'] ?? null;
  const signatureValid = isValidSignature(req, dataId, log);

  let eventRowId: string;
  try {
    const recorded = await recordEvent({
      mpEventId,
      topic,
      resourceId: dataId,
      signatureValid,
      payload: body,
      processingStatus: signatureValid ? 'received' : 'ignored',
    });
    if (recorded === 'DUPLICATE') return reply.status(200).send({ received: true });
    eventRowId = recorded;
  } catch (err) {
    log.error({ err, topic }, 'No se pudo registrar el evento: MP reintentará');
    return reply.status(500).send({ received: false });
  }

  if (!signatureValid) {
    log.warn('Firma inválida, ausente o vencida: evento rechazado');
    return reply.status(401).send({ received: false });
  }

  // Solo procesamos notificaciones de pago.
  if (topic !== 'payment' || !dataId) {
    await markEvent(eventRowId, 'ignored');
    return reply.status(200).send({ received: true });
  }

  // tenant + deposit vienen en la query del notification_url que armamos al crear
  // la preference (no confiamos en el body: solo los usamos para ubicar el
  // deposit y consultar el pago real en MP).
  const tenantId = query['tid'];
  const depositId = query['did'];
  if (!tenantId || !depositId) {
    log.warn('Notificación de seña sin tid/did en la query: ignorada');
    await markEvent(eventRowId, 'ignored');
    return reply.status(200).send({ received: true });
  }

  try {
    const [tenant] = await db
      .select({ schemaName: tenants.schemaName })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!tenant) {
      log.warn({ tenantId }, 'Tenant no encontrado para la seña: ignorado');
      await markEvent(eventRowId, 'ignored');
      return reply.status(200).send({ received: true });
    }

    const tenantDb = getTenantDb(tenant.schemaName);
    const deposit = await repo.findById(tenantDb, depositId);
    if (!deposit) {
      log.warn({ depositId }, 'Seña no encontrada: ignorada');
      await markEvent(eventRowId, 'ignored');
      return reply.status(200).send({ received: true });
    }

    await reconcilePayment(tenantId, tenantDb, deposit, dataId, log);
    await markEvent(eventRowId, 'processed');
    return reply.status(200).send({ received: true });
  } catch (err) {
    log.error({ err, topic }, 'Error procesando webhook de seña: MP reintentará');
    await releaseEvent(eventRowId, err instanceof Error ? err.message : String(err));
    return reply.status(500).send({ received: false });
  }
}

// Endpoint público (sin auth ni tenantGuard). Registrar fuera de /api/v1.
export async function mpDepositsWebhookRoutes(app: FastifyInstance): Promise<void> {
  app.post('/webhooks/mp-deposits', handleWebhook);
}
