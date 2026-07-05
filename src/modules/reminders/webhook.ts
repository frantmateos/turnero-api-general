import * as nodeCrypto from 'node:crypto';
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from 'fastify';
import { and, eq } from 'drizzle-orm';
import { config, isProd } from '../../config/index.js';
import { db, getTenantPool, sql } from '../../db/index.js';
import { tenants } from '../../db/global/schema.js';
import { decodeButtonPayload, sendTextReply } from '../../lib/whatsapp.js';
import {
  applyReminderResponse,
  findTenantSchemaByMessageId,
  updateMessageStatus,
  type DeliveryStatus,
} from './repository.js';

// Webhook de la Cloud API de WhatsApp. Recibe dos tipos de evento:
// - statuses: ciclo de vida de los mensajes enviados (delivered/read/failed),
//   ruteados al tenant vía el índice global wamid → schema.
// - messages: respuestas del paciente. Solo se procesan los taps de botón de
//   los recordatorios (el payload trae tenant + turno); el texto libre no es
//   ruteable con un número de plataforma compartido y se descarta con log.

interface WaStatus {
  id?: string;
  status?: string;
  errors?: { code?: number }[];
}

interface WaMessage {
  from?: string;
  id?: string;
  type?: string;
  button?: { payload?: string; text?: string };
  context?: { id?: string };
}

interface WaChangeValue {
  statuses?: WaStatus[];
  messages?: WaMessage[];
}

interface WebhookBody {
  entry?: { changes?: { value?: WaChangeValue }[] }[];
}

// Auto-respuestas tras el tap (texto libre: el mensaje entrante del paciente
// abre la ventana de servicio de 24 hs, así que es válido y gratis).
const CONFIRM_REPLY = '¡Gracias por confirmar! Te esperamos 💜';
const DECLINE_REPLY =
  'Gracias por avisar. El consultorio fue notificado y se va a contactar con vos para reprogramar.';

const DELIVERY_STATUSES = new Set<string>(['delivered', 'read', 'failed']);

// Firma de Meta: X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(raw body, app
// secret). A diferencia de MP (que firma un manifest), acá se firma el cuerpo
// crudo — por eso el parser scoped del plugin conserva el buffer original.
function isValidSignature(
  rawBody: Buffer | undefined,
  header: string | undefined,
  log: FastifyBaseLogger,
): boolean {
  const secret = config.whatsappAppSecret;
  if (!secret) {
    if (isProd) {
      log.error('WHATSAPP_APP_SECRET ausente en producción: evento rechazado');
      return false;
    }
    log.warn('WHATSAPP_APP_SECRET ausente (dev): verificación de firma omitida');
    return true;
  }
  if (!rawBody || !header?.startsWith('sha256=')) return false;

  const expected = nodeCrypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const expectedBuf = Buffer.from(expected);
  const receivedBuf = Buffer.from(header.slice('sha256='.length));
  return expectedBuf.length === receivedBuf.length &&
    nodeCrypto.timingSafeEqual(expectedBuf, receivedBuf);
}

// GET de verificación: Meta lo llama una vez al configurar la URL del webhook
// y espera el hub.challenge en texto plano si el verify token coincide.
function handleVerify(req: FastifyRequest, reply: FastifyReply): FastifyReply {
  const q = req.query as Record<string, string | undefined>;
  if (
    q['hub.mode'] === 'subscribe' &&
    config.whatsappWebhookVerifyToken &&
    q['hub.verify_token'] === config.whatsappWebhookVerifyToken &&
    q['hub.challenge']
  ) {
    return reply.type('text/plain').send(q['hub.challenge']);
  }
  return reply.status(403).send({ error: 'verify token inválido' });
}

async function processStatus(status: WaStatus, log: FastifyBaseLogger): Promise<void> {
  if (!status.id || !status.status || !DELIVERY_STATUSES.has(status.status)) return;
  const schema = await findTenantSchemaByMessageId(sql, status.id);
  if (!schema) {
    // Mensaje que no salió del motor de recordatorios (o índice perdido).
    log.debug({ wamid: status.id }, 'Estado sin mensaje indexado: ignorado');
    return;
  }
  const { client } = getTenantPool(schema);
  await updateMessageStatus(
    client,
    status.id,
    status.status as DeliveryStatus,
    status.errors?.[0]?.code ?? null,
  );
}

async function processMessage(message: WaMessage, log: FastifyBaseLogger): Promise<void> {
  if (message.type !== 'button' || !message.button?.payload) {
    log.info({ type: message.type }, 'Mensaje entrante no ruteable: ignorado');
    return;
  }

  const payload = decodeButtonPayload(message.button.payload);
  if (!payload) {
    log.warn('Payload de botón inválido: ignorado');
    return;
  }

  // El payload viajó por el teléfono del paciente: NUNCA se confía. El schema
  // se valida contra la tabla de tenants antes de tocar un pool (evita que un
  // payload forjado inyecte un search_path arbitrario) y el turno se re-valida
  // en la query (existe, sigue esperado, está en el futuro).
  const [tenant] = await db
    .select({ schemaName: tenants.schemaName })
    .from(tenants)
    .where(and(eq(tenants.schemaName, payload.tenantSchema), eq(tenants.active, true)))
    .limit(1);
  if (!tenant) {
    log.warn({ schema: payload.tenantSchema }, 'Payload con tenant desconocido: ignorado');
    return;
  }

  const { client } = getTenantPool(tenant.schemaName);
  const response = payload.reply === 'yes' ? 'confirmed' : 'declined';
  const applied = await applyReminderResponse(client, {
    appointmentId: payload.appointmentId,
    response,
    contextWamid: message.context?.id ?? null,
  });

  if (!applied) {
    log.info(
      { appointment: payload.appointmentId, schema: tenant.schemaName },
      'Respuesta sobre turno no aplicable (pasado, cancelado o inexistente): ignorada',
    );
    return;
  }

  log.info(
    { appointment: payload.appointmentId, schema: tenant.schemaName, response },
    'Respuesta de recordatorio aplicada',
  );

  if (message.from) {
    // Best-effort: sendTextReply loguea sus propios fallos, nunca corta el flujo.
    void sendTextReply(message.from, response === 'confirmed' ? CONFIRM_REPLY : DECLINE_REPLY);
  }
}

async function handleEvent(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const log = req.log.child({ module: 'whatsapp-webhook' });
  const rawBody = (req as FastifyRequest & { rawBody?: Buffer }).rawBody;

  if (!isValidSignature(rawBody, req.headers['x-hub-signature-256'] as string | undefined, log)) {
    log.warn('Firma inválida o ausente: evento rechazado');
    return reply.status(401).send({ received: false });
  }

  try {
    const body = (req.body ?? {}) as WebhookBody;
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (!value) continue;
        for (const status of value.statuses ?? []) {
          await processStatus(status, log);
        }
        for (const message of value.messages ?? []) {
          await processMessage(message, log);
        }
      }
    }
    return reply.status(200).send({ received: true });
  } catch (err) {
    // 500 para que Meta reintente: los updates son idempotentes (upgrade-only
    // de estados, respuestas re-validadas), reintentar es seguro.
    log.error({ err }, 'Error procesando webhook: Meta reintentará');
    return reply.status(500).send({ received: false });
  }
}

// Endpoint público (sin auth ni resolveTenant). Registrar fuera del grupo /api/v1.
export async function whatsappWebhookRoutes(app: FastifyInstance): Promise<void> {
  // Parser scoped a este plugin (los content type parsers respetan la
  // encapsulación de Fastify): conserva el raw body para la firma HMAC sin
  // afectar el parseo JSON del resto de la app. Hay que remover el heredado
  // dentro del scope antes de redefinirlo.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body as Buffer;
    try {
      const text = (body as Buffer).toString('utf8');
      done(null, text.length > 0 ? JSON.parse(text) : {});
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  app.get('/webhooks/whatsapp', handleVerify);
  app.post('/webhooks/whatsapp', handleEvent);
}
