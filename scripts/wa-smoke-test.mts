/**
 * Smoke test de envío de recordatorios WhatsApp (Meta Cloud API).
 *
 * NO toca la base de datos ni el scheduler: replica el body real de
 * `buildReminderRequestBody` y postea directo a Graph API. Sirve para validar
 * en prod que el token, el phone number id y las plantillas aprobadas de Meta
 * funcionan, sin esperar al cron de 10 minutos.
 *
 * Requisitos: exportar (o pasar por env de Railway) estas variables:
 *   WHATSAPP_ACCESS_TOKEN     token permanente del System User
 *   WHATSAPP_PHONE_NUMBER_ID  id del número emisor
 *
 * Uso:
 *   tsx scripts/wa-smoke-test.mts +5493511234567 [templateKey]
 *   # templateKey: casual (default) | formal | short | formal_cancellation
 *
 * En Railway:
 *   railway run tsx scripts/wa-smoke-test.mts +5493511234567
 *
 * OJO: en modo desarrollo/sandbox de Meta el número destino debe estar en la
 * lista de destinatarios permitidos del número emisor.
 */

const GRAPH_API_BASE = 'https://graph.facebook.com/v23.0';
const REMINDER_TZ = 'America/Argentina/Buenos_Aires';

const TEMPLATES: Record<
  string,
  {
    metaName: string;
    language: string;
    requiresCancellationCutoff?: boolean;
    requiresContactPhone?: boolean;
  }
> = {
  casual: { metaName: 'reminder_casual', language: 'es_AR' },
  formal: { metaName: 'reminder_formal', language: 'es_AR', requiresContactPhone: true },
  short: { metaName: 'reminder_short', language: 'es_AR' },
  formal_cancellation: {
    metaName: 'reminder_cancelacion_v2',
    language: 'es_AR',
    requiresCancellationCutoff: true,
    requiresContactPhone: true,
  },
};

const token = process.env.WHATSAPP_ACCESS_TOKEN;
const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
const to = process.argv[2];
const templateKey = process.argv[3] ?? 'casual';

if (!token || !phoneNumberId) {
  console.error('Falta WHATSAPP_ACCESS_TOKEN y/o WHATSAPP_PHONE_NUMBER_ID en el entorno.');
  process.exit(1);
}
if (!to) {
  console.error('Falta el número destino. Uso: tsx scripts/wa-smoke-test.mts +549XXXXXXXXXX [templateKey]');
  process.exit(1);
}
const template = TEMPLATES[templateKey];
if (!template) {
  console.error(`templateKey inválido: ${templateKey}. Opciones: ${Object.keys(TEMPLATES).join(', ')}`);
  process.exit(1);
}

// Turno de ejemplo dentro de 24 hs para que fecha/hora rendericen realista.
const when = new Date(Date.now() + 24 * 60 * 60 * 1000);
const fecha = new Intl.DateTimeFormat('es-AR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: REMINDER_TZ,
}).format(when);
const hora = new Intl.DateTimeFormat('es-AR', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: REMINDER_TZ,
}).format(when);

const bodyParameters: { type: 'text'; text: string }[] = [
  { type: 'text', text: 'Test' },
  { type: 'text', text: 'sesión de prueba' },
  { type: 'text', text: fecha },
  { type: 'text', text: hora },
  { type: 'text', text: 'Consultorio Demo' },
];
if (template.requiresCancellationCutoff) {
  bodyParameters.push({ type: 'text', text: '20' });
}
if (template.requiresContactPhone) {
  bodyParameters.push({ type: 'text', text: '+54 351 123-4567' });
}

const body = {
  messaging_product: 'whatsapp',
  to,
  type: 'template',
  template: {
    name: template.metaName,
    language: { code: template.language },
    components: [
      { type: 'body', parameters: bodyParameters },
      { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'smoke-test-yes' }] },
      { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'smoke-test-no' }] },
    ],
  },
};

const res = await fetch(`${GRAPH_API_BASE}/${phoneNumberId}/messages`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const payload = await res.json().catch(() => ({}));
if (!res.ok) {
  console.error(`❌ Falló (HTTP ${res.status}):`);
  console.error(JSON.stringify(payload, null, 2));
  process.exit(1);
}
const wamid = (payload as { messages?: { id?: string }[] }).messages?.[0]?.id;
console.log(`✅ Enviado. wamid: ${wamid}`);
console.log('Revisá el WhatsApp del número destino. El estado (delivered/read) llega por webhook.');
