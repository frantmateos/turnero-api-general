/**
 * Actualiza las plantillas de recordatorio en Meta (WhatsApp Cloud API) para
 * agregar la frase de teléfono de contacto a `reminder_formal` (variable {{6}})
 * y `reminder_cancelacion` (variable {{7}}).
 *
 * Editar una plantilla aprobada dispara una NUEVA revisión de Meta: la versión
 * vigente sigue funcionando hasta que la edición quede APPROVED. Recién ahí
 * (status APPROVED de AMBAS) hay que desplegar el código que manda el parámetro
 * extra. Si se despliega antes, los envíos fallan con 132000 (cantidad de
 * parámetros) y quedan marcados como fallo permanente.
 *
 * Requisitos (env, o pasados por Railway):
 *   WHATSAPP_ACCESS_TOKEN            token del System User con permiso
 *                                    whatsapp_business_management
 *   WHATSAPP_BUSINESS_ACCOUNT_ID     WABA ID (no está en la config de la app;
 *                                    se saca del Business Manager)
 *
 * Uso:
 *   tsx scripts/wa-update-templates.mts            # dry-run: solo imprime qué haría
 *   tsx scripts/wa-update-templates.mts --apply    # aplica la edición en Meta
 *
 * Tras aplicar, revisar el estado con:
 *   GET /{WABA_ID}/message_templates?fields=name,status  (o el Business Manager)
 */

const GRAPH_API_BASE = 'https://graph.facebook.com/v23.0';

// Componentes finales de cada plantilla. El texto y el ORDEN de las variables
// deben coincidir con REMINDER_TEMPLATES y buildReminderRequestBody
// (src/lib/whatsapp.ts). `example` es obligatorio para Meta.
const TEMPLATE_DEFS = [
  {
    name: 'reminder_formal',
    category: 'UTILITY',
    language: 'es_AR',
    components: [
      {
        type: 'BODY',
        text:
          'Hola {{1}}, le recordamos su turno de {{2}} el día {{3}} a las {{4}} hs en {{5}}. Muchas gracias.\n\nAnte cualquier consulta, puede comunicarse al {{6}}. ¡Muchas gracias!',
        example: {
          body_text: [
            ['María', 'Limpieza facial', 'lunes 7 de julio', '15:30', 'Estética Bella', '+54 351 123-4567'],
          ],
        },
      },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'QUICK_REPLY', text: 'Sí, asistiré' },
          { type: 'QUICK_REPLY', text: 'No podré asistir' },
        ],
      },
    ],
  },
  {
    // El `reminder_cancelacion` original quedó PENDING y Meta no permite editar
    // plantillas en revisión, así que la versión con teléfono va como nueva.
    name: 'reminder_cancelacion_v2',
    category: 'UTILITY',
    language: 'es_AR',
    components: [
      {
        type: 'BODY',
        text:
          'Hola {{1}},\n\nLe recordamos su turno de {{2}} el día {{3}} a las {{4}} hs en {{5}}.\n\nLe informamos que las cancelaciones solo se aceptan hasta las {{6}} hs del día anterior al turno; pasado ese horario, la sesión se considerará realizada y deberá ser abonada. Agradecemos su comprensión.\n\nAnte cualquier consulta, puede comunicarse al {{7}}. ¡Muchas gracias!',
        example: {
          body_text: [
            ['María', 'Limpieza facial', 'lunes 7 de julio', '15:30', 'Estética Bella', '20', '+54 351 123-4567'],
          ],
        },
      },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'QUICK_REPLY', text: 'Sí, asistiré' },
          { type: 'QUICK_REPLY', text: 'No podré asistir' },
        ],
      },
    ],
  },
];

const token = process.env.WHATSAPP_ACCESS_TOKEN;
const wabaId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
const apply = process.argv.includes('--apply');

if (!token || !wabaId) {
  console.error(
    'Falta WHATSAPP_ACCESS_TOKEN y/o WHATSAPP_BUSINESS_ACCOUNT_ID en el entorno.',
  );
  process.exit(1);
}

interface MetaTemplate {
  id: string;
  name: string;
  language: string;
  status: string;
}

async function listTemplates(): Promise<MetaTemplate[]> {
  const url = `${GRAPH_API_BASE}/${wabaId}/message_templates?fields=id,name,language,status&limit=200`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const payload = (await res.json()) as { data?: MetaTemplate[]; error?: unknown };
  if (!res.ok) {
    throw new Error(`No se pudieron listar las plantillas: ${JSON.stringify(payload)}`);
  }
  return payload.data ?? [];
}

// Meta solo permite editar plantillas en estos estados; PENDING/IN_APPEAL no.
const EDITABLE_STATUSES = new Set(['APPROVED', 'REJECTED', 'PAUSED']);

async function editTemplate(id: string, def: (typeof TEMPLATE_DEFS)[number]): Promise<void> {
  const res = await fetch(`${GRAPH_API_BASE}/${id}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ category: def.category, components: def.components }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Falló la edición de ${def.name}: ${JSON.stringify(payload)}`);
  }
  console.log(`  ✅ ${def.name}: edición enviada (queda en revisión de Meta).`);
}

async function createTemplate(def: (typeof TEMPLATE_DEFS)[number]): Promise<void> {
  const res = await fetch(`${GRAPH_API_BASE}/${wabaId}/message_templates`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: def.name,
      category: def.category,
      language: def.language,
      components: def.components,
    }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Falló la creación de ${def.name}: ${JSON.stringify(payload)}`);
  }
  console.log(`  ✅ ${def.name}: creada (queda en revisión de Meta).`);
}

const existing = await listTemplates();

for (const def of TEMPLATE_DEFS) {
  const match = existing.find((t) => t.name === def.name && t.language === def.language);
  if (!match) {
    console.log(`${def.name}: no existe → se crea.`);
    if (!apply) {
      console.log('  (dry-run) Se crearía con el texto nuevo. Corré con --apply para aplicar.');
      continue;
    }
    await createTemplate(def);
    continue;
  }
  console.log(`${def.name} (id ${match.id}, status actual: ${match.status})`);
  if (!EDITABLE_STATUSES.has(match.status)) {
    console.log(`  ⏭️  En estado ${match.status} (no editable): se saltea. Reintentá cuando resuelva.`);
    continue;
  }
  if (!apply) {
    console.log('  (dry-run) Se editaría con el nuevo texto. Corré con --apply para aplicar.');
    continue;
  }
  await editTemplate(match.id, def);
}

if (!apply) {
  console.log('\nDry-run. Nada se modificó. Volvé a correr con --apply cuando quieras aplicar.');
} else {
  console.log(
    '\nEdiciones enviadas. Esperá a que AMBAS queden en status APPROVED antes de desplegar el código nuevo.',
  );
}
