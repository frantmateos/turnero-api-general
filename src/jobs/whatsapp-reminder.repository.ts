import type { Sql } from 'postgres';

// Repositorio del motor de recordatorios por WhatsApp. Las funciones de tenant
// reciben el `Sql` del pool del tenant (search_path y timezone Argentina ya
// fijados a nivel de conexión); las globales reciben el `sql` del pool public.

const TZ = 'America/Argentina/Buenos_Aires';

// ─── Settings del tenant ──────────────────────────────────────────────────────

export interface WhatsappReminderSettings {
  enabled: boolean;
  templateKey: string;
  /** Horas antes del turno en que se envía cada recordatorio (ej. [48, 24, 4]). */
  offsets: number[];
  countryCode: string;
  clinicName: string;
  /** Hora límite de cancelación (variable {cancelacion} de la plantilla con política). */
  cancellationCutoff: string;
  /** Teléfono de contacto (variable {telefono} de las plantillas que lo requieren); '' si no está configurado. */
  contactPhone: string;
  /** Cupo mensual propio del tenant; null = usa el default de plataforma. */
  monthlyLimitOverride: number | null;
}

export async function getWhatsappReminderSettings(client: Sql): Promise<WhatsappReminderSettings> {
  const rows = await client<{ key: string; value: string }[]>`
    SELECT key, value FROM settings
    WHERE key IN (
      'whatsapp_reminders_enabled',
      'whatsapp_reminder_template',
      'whatsapp_reminder_offsets',
      'whatsapp_country_code',
      'whatsapp_cancellation_cutoff',
      'whatsapp_contact_phone',
      'whatsapp_monthly_limit',
      'clinic_name'
    )
  `;
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const offsets = (map['whatsapp_reminder_offsets'] ?? '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  const overrideRaw = Number(map['whatsapp_monthly_limit']);
  const monthlyLimitOverride =
    Number.isInteger(overrideRaw) && overrideRaw > 0 ? overrideRaw : null;
  return {
    enabled: map['whatsapp_reminders_enabled'] === 'true',
    templateKey: map['whatsapp_reminder_template'] ?? '',
    offsets,
    countryCode: map['whatsapp_country_code'] || '54',
    clinicName: map['clinic_name'] ?? '',
    cancellationCutoff: map['whatsapp_cancellation_cutoff'] || '20',
    contactPhone: map['whatsapp_contact_phone'] ?? '',
    monthlyLimitOverride,
  };
}

// ─── Selección de candidatos ──────────────────────────────────────────────────

export interface CandidateAppointment {
  id: string;
  /** ISO UTC (el pool devuelve timestamptz como texto; se normaliza en SQL). */
  datetime: string;
  phone: string;
  clientFirstName: string;
  treatmentName: string | null;
}

// Turnos futuros dentro de la ventana del offset más grande, con margen mínimo
// de 1 hora (un recordatorio a minutos del turno es ruido), sin respuesta
// previa del paciente (si ya confirmó/rechazó no se le vuelve a preguntar) y
// con teléfono cargado. Qué offset dispara para cada uno se decide en el job.
export async function findCandidateAppointments(
  client: Sql,
  maxOffsetHours: number,
): Promise<CandidateAppointment[]> {
  return client<CandidateAppointment[]>`
    SELECT
      a.id,
      to_char(a.datetime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime,
      c.phone,
      c.first_name AS "clientFirstName",
      t.name AS "treatmentName"
    FROM appointments a
    JOIN clients c ON c.id = a.client_id
    LEFT JOIN treatments t ON t.id = a.treatment_id
    WHERE a.attendance = 'expected'
      AND a.booking_status <> 'pending'
      AND a.cancelled_at IS NULL
      AND a.confirmation_status = 'none'
      AND c.deleted_at IS NULL
      AND c.phone IS NOT NULL
      AND c.phone <> ''
      AND a.datetime > now() + interval '1 hour'
      AND a.datetime <= now() + make_interval(hours => ${maxOffsetHours})
    ORDER BY a.datetime
  `;
}

// Offsets que ya tienen fila vigente (enviado, fallido u omitido) por turno.
// Las filas superseded no cuentan: el turno se reprogramó y puede re-enviarse.
export async function findExistingOffsets(
  client: Sql,
  appointmentIds: string[],
): Promise<Map<string, Set<number>>> {
  if (appointmentIds.length === 0) return new Map();
  const rows = await client<{ appointmentId: string; offsetHours: number }[]>`
    SELECT appointment_id AS "appointmentId", offset_hours AS "offsetHours"
    FROM reminder_messages
    WHERE appointment_id = ANY(${appointmentIds}) AND NOT superseded
  `;
  const map = new Map<string, Set<number>>();
  for (const row of rows) {
    if (!map.has(row.appointmentId)) map.set(row.appointmentId, new Set());
    map.get(row.appointmentId)!.add(row.offsetHours);
  }
  return map;
}

// ─── Claim e idempotencia ─────────────────────────────────────────────────────

// Reclama el envío de forma atómica contra el índice único parcial
// (appointment_id, offset_hours) WHERE NOT superseded. Devuelve null si otra
// corrida ya lo tomó. Se hace ANTES de enviar para no duplicar mensajes.
export async function claimReminder(
  client: Sql,
  data: {
    appointmentId: string;
    offsetHours: number;
    templateKey: string;
    phone: string;
    status: 'sent' | 'failed' | 'skipped';
    errorCode?: number | null;
  },
): Promise<string | null> {
  const rows = await client<{ id: string }[]>`
    INSERT INTO reminder_messages (appointment_id, offset_hours, template_key, phone, status, error_code)
    VALUES (${data.appointmentId}, ${data.offsetHours}, ${data.templateKey}, ${data.phone}, ${data.status}, ${data.errorCode ?? null})
    ON CONFLICT (appointment_id, offset_hours) WHERE NOT superseded DO NOTHING
    RETURNING id
  `;
  return rows[0]?.id ?? null;
}

// Marca los offsets mayores ya vencidos como omitidos: cuando una reserva entra
// tarde (ej. turno a 20 hs con offsets 48+24+4) solo se envía el offset más
// chico y los otros quedan bloqueados para siempre — sin esto, la próxima
// corrida los dispararía y el paciente recibiría mensajes duplicados.
export async function insertSkippedMarkers(
  client: Sql,
  appointmentId: string,
  offsets: number[],
  templateKey: string,
  phone: string,
): Promise<void> {
  for (const offset of offsets) {
    await claimReminder(client, {
      appointmentId,
      offsetHours: offset,
      templateKey,
      phone,
      status: 'skipped',
    });
  }
}

export async function markSent(client: Sql, id: string, waMessageId: string): Promise<void> {
  await client`
    UPDATE reminder_messages SET wa_message_id = ${waMessageId} WHERE id = ${id}
  `;
}

export async function markFailed(client: Sql, id: string, errorCode: number | null): Promise<void> {
  await client`
    UPDATE reminder_messages SET status = 'failed', error_code = ${errorCode} WHERE id = ${id}
  `;
}

// Libera el claim tras un fallo transitorio para que la próxima corrida
// (10 min después) reintente.
export async function deleteClaim(client: Sql, id: string): Promise<void> {
  await client`DELETE FROM reminder_messages WHERE id = ${id}`;
}

// ─── Presupuesto diario global (tier de Meta) ────────────────────────────────

// Envíos del día (día calendario en hora Argentina) en toda la plataforma.
// Check-then-send: hay carrera teórica dentro de un batch paralelo (±4 sobre
// el límite), aceptable porque el advisory lock del job serializa corridas y
// el tier de Meta no es un límite exacto sino una banda.
export async function countSentToday(globalSql: Sql): Promise<number> {
  const rows = await globalSql<[{ n: number }]>`
    SELECT count(*)::int AS n
    FROM whatsapp_message_index
    WHERE created_at >= date_trunc('day', now() AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}
  `;
  return rows[0]?.n ?? 0;
}

// ─── Cupo mensual por tenant (lo que incluye el plan) ─────────────────────────

// Envíos exitosos del tenant en el mes calendario en curso (hora Argentina).
// Fuente: whatsapp_message_index, que solo tiene una fila por mensaje realmente
// enviado y nunca se marca superseded → cuenta fiel para facturar el cupo.
export async function countSentThisMonth(globalSql: Sql, tenantSchema: string): Promise<number> {
  const rows = await globalSql<[{ n: number }]>`
    SELECT count(*)::int AS n
    FROM whatsapp_message_index
    WHERE tenant_schema = ${tenantSchema}
      AND created_at >= date_trunc('month', now() AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}
  `;
  return rows[0]?.n ?? 0;
}

// Registra el wamid → schema para que el webhook rutee estados y respuestas.
export async function registerSentMessage(
  globalSql: Sql,
  waMessageId: string,
  tenantSchema: string,
): Promise<void> {
  await globalSql`
    INSERT INTO whatsapp_message_index (wa_message_id, tenant_schema)
    VALUES (${waMessageId}, ${tenantSchema})
    ON CONFLICT (wa_message_id) DO NOTHING
  `;
}

