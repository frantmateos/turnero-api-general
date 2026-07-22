import { config } from '../config/index.js';
import { moduleLogger } from './logger.js';
import { normalizePhoneForWhatsApp } from './phone.js';

const log = moduleLogger('whatsapp');

const GRAPH_API_BASE = 'https://graph.facebook.com/v23.0';
const REMINDER_TZ = 'America/Argentina/Buenos_Aires';

// ─── Registro de plantillas ───────────────────────────────────────────────────

// Plantillas UTILITY aprobadas en el Business Manager de la plataforma. La
// clínica elige una por key desde settings; el texto NO es editable (Meta solo
// permite enviar plantillas pre-aprobadas). `preview` y `buttons` se exponen
// al frontend para mostrar cómo se ve el mensaje.
// Variables (en orden): 1 cliente, 2 servicio, 3 fecha, 4 hora, 5 clínica.
// Meta exige variables posicionales sin huecos, así que las variables extra se
// agregan al final EN EL ORDEN de los flags de abajo (ver buildReminderRequestBody):
//   - requiresCancellationCutoff → hora límite de cancelación
//   - requiresContactPhone       → teléfono de contacto del consultorio
// Por eso el teléfono es {{6}} en `formal` (sin cutoff) y {{7}} en
// `formal_cancellation` (con cutoff en {{6}}).
export interface ReminderTemplate {
  key: string;
  metaName: string;
  language: string;
  preview: string;
  buttons: { yes: string; no: string };
  // Cuando es true la plantilla lleva una variable extra ({cancelacion}):
  // la hora límite de cancelación que cada consultorio configura en settings.
  requiresCancellationCutoff?: boolean;
  // Cuando es true la plantilla lleva una variable extra ({telefono}): el
  // teléfono de contacto que cada consultorio configura en settings (requerido).
  requiresContactPhone?: boolean;
}

export const REMINDER_TEMPLATES: Record<string, ReminderTemplate> = {
  casual: {
    key: 'casual',
    metaName: 'reminder_casual',
    language: 'es_AR',
    preview:
      '¡Hola {cliente}! Te esperamos el {fecha} a las {hora} hs para tu {servicio} en {clinica} 💜',
    buttons: { yes: 'Sí, voy', no: 'No puedo asistir' },
  },
  formal: {
    key: 'formal',
    metaName: 'reminder_formal',
    language: 'es_AR',
    preview:
      'Hola {cliente}, le recordamos su turno de {servicio} el día {fecha} a las {hora} hs en {clinica}. Muchas gracias.\n\nAnte cualquier consulta, puede comunicarse al {telefono}. ¡Muchas gracias!',
    buttons: { yes: 'Sí, asistiré', no: 'No podré asistir' },
    requiresContactPhone: true,
  },
  short: {
    key: 'short',
    metaName: 'reminder_short',
    language: 'es_AR',
    preview:
      'Recordatorio: {cliente}, tenés tu turno de {servicio} el {fecha} a las {hora} hs en {clinica}. ¡Te esperamos!',
    buttons: { yes: 'Confirmo', no: 'No puedo' },
  },
  formal_cancellation: {
    key: 'formal_cancellation',
    // v2: el `reminder_cancelacion` original quedó PENDING y no es editable;
    // la versión con teléfono de contacto ({{7}}) va bajo un nombre nuevo.
    metaName: 'reminder_cancelacion_v2',
    language: 'es_AR',
    preview:
      'Hola {cliente},\n\nLe recordamos su turno de {servicio} el día {fecha} a las {hora} hs en {clinica}.\n\nLe informamos que las cancelaciones solo se aceptan hasta {cancelacion} hs previas al turno; pasado ese horario, la sesión se considerará realizada y deberá ser abonada. Agradecemos su comprensión.\n\nAnte cualquier consulta, puede comunicarse al {telefono}. ¡Muchas gracias!',
    buttons: { yes: 'Sí, asistiré', no: 'No podré asistir' },
    requiresCancellationCutoff: true,
    requiresContactPhone: true,
  },
};

export const DEFAULT_TEMPLATE_KEY = 'casual';

export function resolveTemplate(key: string | undefined): ReminderTemplate {
  return REMINDER_TEMPLATES[key ?? ''] ?? REMINDER_TEMPLATES[DEFAULT_TEMPLATE_KEY]!;
}

// ─── Payload de botones ───────────────────────────────────────────────────────

// El payload viaja hasta el teléfono del paciente y vuelve en el webhook al
// tocar el botón: es la ÚNICA forma de rutear la respuesta al tenant/turno
// correcto con un número de plataforma compartido. Solo IDs, nunca datos
// sensibles, y el webhook re-valida todo contra la DB antes de aplicar.
export interface ButtonPayload {
  tenantSchema: string;
  appointmentId: string;
  reply: 'yes' | 'no';
}

export function encodeButtonPayload(p: ButtonPayload): string {
  return JSON.stringify({ t: p.tenantSchema, a: p.appointmentId, r: p.reply });
}

export function decodeButtonPayload(raw: string): ButtonPayload | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { t, a, r } = parsed as Record<string, unknown>;
    if (typeof t !== 'string' || typeof a !== 'string' || (r !== 'yes' && r !== 'no')) {
      return null;
    }
    return { tenantSchema: t, appointmentId: a, reply: r };
  } catch {
    return null;
  }
}

// ─── Errores ──────────────────────────────────────────────────────────────────

// Códigos de la Cloud API que no se resuelven reintentando: el motor marca el
// mensaje como fallido definitivo en vez de liberar el claim.
const PERMANENT_ERROR_CODES = new Set([
  100, // parámetro inválido (número mal formado)
  131008, // campo requerido faltante
  131009, // valor de parámetro inválido
  131021, // destinatario igual al remitente
  131026, // el destinatario no puede recibir (no tiene WhatsApp / bloqueó)
  132000, // cantidad de parámetros no coincide con la plantilla
  132001, // la plantilla no existe o no está aprobada
]);

export class WhatsAppSendError extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
    readonly permanent: boolean,
  ) {
    super(message);
    this.name = 'WhatsAppSendError';
  }
}

export function isPermanentErrorCode(code: number | undefined): boolean {
  return code !== undefined && PERMANENT_ERROR_CODES.has(code);
}

// ─── Cliente ──────────────────────────────────────────────────────────────────

export function isWhatsAppConfigured(): boolean {
  return Boolean(config.whatsappAccessToken && config.whatsappPhoneNumberId);
}

export interface ReminderMessageData {
  patientName: string;
  clinicName: string; // vacío si el consultorio no lo configuró
  when: Date;
  treatmentName: string | null;
  // Hora límite de cancelación (solo para plantillas con requiresCancellationCutoff).
  cancellationCutoff?: string | null;
  // Teléfono de contacto del consultorio (solo para plantillas con
  // requiresContactPhone). El job garantiza que no llegue vacío.
  contactPhone?: string | null;
}

// Valor por defecto de la hora límite de cancelación si el consultorio eligió
// la plantilla con política pero no cargó la hora: evita mandar 5 params a una
// plantilla que Meta espera con 6 (fallaría el envío).
const DEFAULT_CANCELLATION_CUTOFF = '20';

// Exportado para tests: arma el body del POST /messages sin efectos.
export function buildReminderRequestBody(
  toPhone: string,
  template: ReminderTemplate,
  data: ReminderMessageData,
  payloads: { yes: string; no: string },
): Record<string, unknown> {
  const fecha = new Intl.DateTimeFormat('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: REMINDER_TZ,
  }).format(data.when);
  const hora = new Intl.DateTimeFormat('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: REMINDER_TZ,
  }).format(data.when);

  const bodyParameters: { type: 'text'; text: string }[] = [
    { type: 'text', text: data.patientName },
    { type: 'text', text: data.treatmentName ?? 'tu sesión' },
    { type: 'text', text: fecha },
    { type: 'text', text: hora },
    { type: 'text', text: data.clinicName || 'nuestro consultorio' },
  ];
  // Variables extra al final, EN ESTE ORDEN (debe coincidir con el orden de las
  // variables de la plantilla aprobada en Meta y con los flags de la interface).
  // 1) Hora límite de cancelación. Solo en plantillas que la declaran.
  if (template.requiresCancellationCutoff) {
    bodyParameters.push({
      type: 'text',
      text: data.cancellationCutoff || DEFAULT_CANCELLATION_CUTOFF,
    });
  }
  // 2) Teléfono de contacto. Solo en plantillas que lo declaran. El job no envía
  // si falta (ver sendOne), pero se deja un fallback defensivo para no mandar un
  // parámetro vacío que Meta rechazaría (132000).
  if (template.requiresContactPhone) {
    bodyParameters.push({
      type: 'text',
      text: data.contactPhone || 'el consultorio',
    });
  }

  return {
    messaging_product: 'whatsapp',
    to: toPhone,
    type: 'template',
    template: {
      name: template.metaName,
      language: { code: template.language },
      components: [
        {
          type: 'body',
          parameters: bodyParameters,
        },
        {
          type: 'button',
          sub_type: 'quick_reply',
          index: '0',
          parameters: [{ type: 'payload', payload: payloads.yes }],
        },
        {
          type: 'button',
          sub_type: 'quick_reply',
          index: '1',
          parameters: [{ type: 'payload', payload: payloads.no }],
        },
      ],
    },
  };
}

interface GraphErrorBody {
  error?: { code?: number; message?: string };
}

async function postMessage(body: Record<string, unknown>): Promise<string> {
  // Sin timeout, un colgado de la Graph API retiene indefinidamente la
  // conexión a Postgres que el job de recordatorios mantiene abierta (ver
  // withJobLock en jobs/scheduler.ts) — mismo patrón que mp.client.ts.
  const res = await fetch(`${GRAPH_API_BASE}/${config.whatsappPhoneNumberId}/messages`, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `Bearer ${config.whatsappAccessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let code: number | undefined;
    let message = `WhatsApp API HTTP ${res.status}`;
    try {
      const payload = (await res.json()) as GraphErrorBody;
      code = payload.error?.code;
      message = payload.error?.message ?? message;
    } catch {
      // Cuerpo no-JSON: queda el mensaje genérico con el status.
    }
    throw new WhatsAppSendError(message, code, isPermanentErrorCode(code));
  }

  const payload = (await res.json()) as { messages?: { id?: string }[] };
  const wamid = payload.messages?.[0]?.id;
  if (!wamid) {
    throw new WhatsAppSendError('Respuesta sin wamid', undefined, false);
  }
  return wamid;
}

/**
 * Envía el recordatorio de turno como plantilla con botones de confirmación.
 * Devuelve el wamid (id del mensaje en Meta) para correlacionar los estados
 * que llegan por webhook.
 */
export async function sendAppointmentReminder(
  toPhone: string,
  templateKey: string,
  data: ReminderMessageData,
  buttonContext: { tenantSchema: string; appointmentId: string },
): Promise<string> {
  if (!isWhatsAppConfigured()) {
    throw new WhatsAppSendError('WhatsApp no configurado', undefined, false);
  }
  const template = resolveTemplate(templateKey);
  const body = buildReminderRequestBody(toPhone, template, data, {
    yes: encodeButtonPayload({ ...buttonContext, reply: 'yes' }),
    no: encodeButtonPayload({ ...buttonContext, reply: 'no' }),
  });
  return postMessage(body);
}

// ─── Link de pago de seña ─────────────────────────────────────────────────────

// Plantilla UTILITY para mandar el link de seña. El link va en el cuerpo (Meta
// lo linkea automáticamente); no lleva botones. Debe estar creada y APROBADA en
// Meta con este nombre y 5 variables en este orden. El cuerpo NO puede terminar
// en variable (por eso cierra con texto fijo).
// Variables: 1 cliente · 2 servicio · 3 monto · 4 clínica · 5 link
export const DEPOSIT_LINK_TEMPLATE = {
  metaName: 'deposit_link',
  language: 'es_AR',
} as const;

export interface DepositLinkWhatsappData {
  link: string;
  amount: string; // "15000.00"
  clinicName: string;
  clientName: string;
  treatmentName: string;
  countryCode?: string;
}

// Exportado para tests: arma el body del POST /messages sin efectos.
export function buildDepositLinkRequestBody(
  toPhone: string,
  data: DepositLinkWhatsappData,
): Record<string, unknown> {
  const amount = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(
    Number(data.amount) || 0,
  );
  return {
    messaging_product: 'whatsapp',
    to: toPhone,
    type: 'template',
    template: {
      name: DEPOSIT_LINK_TEMPLATE.metaName,
      language: { code: DEPOSIT_LINK_TEMPLATE.language },
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: data.clientName || 'Hola' },
            { type: 'text', text: data.treatmentName || 'tu turno' },
            { type: 'text', text: amount },
            { type: 'text', text: data.clinicName || 'nuestro consultorio' },
            { type: 'text', text: data.link },
          ],
        },
      ],
    },
  };
}

/**
 * Envía el link de pago de seña por WhatsApp (plantilla UTILITY). Normaliza el
 * teléfono; lanza WhatsAppSendError si no está configurado o el número es inválido.
 */
export async function sendDepositLinkWhatsapp(
  rawPhone: string,
  data: DepositLinkWhatsappData,
): Promise<string> {
  if (!isWhatsAppConfigured()) {
    throw new WhatsAppSendError('WhatsApp no configurado', undefined, false);
  }
  const to = normalizePhoneForWhatsApp(rawPhone, data.countryCode);
  if (!to) {
    throw new WhatsAppSendError('Teléfono inválido', 100, true);
  }
  return postMessage(buildDepositLinkRequestBody(to, data));
}

/**
 * Respuesta automática de texto libre tras un tap de botón. Válida (y gratis)
 * porque el mensaje entrante del paciente abre la ventana de servicio de 24 hs.
 * Best-effort: si falla solo se loguea, nunca corta el flujo del webhook.
 */
export async function sendTextReply(toPhone: string, text: string): Promise<void> {
  if (!isWhatsAppConfigured()) return;
  try {
    await postMessage({
      messaging_product: 'whatsapp',
      to: toPhone,
      type: 'text',
      text: { body: text },
    });
  } catch (err) {
    log.warn({ err }, 'No se pudo enviar la auto-respuesta');
  }
}
