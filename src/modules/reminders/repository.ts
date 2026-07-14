import type { Sql } from 'postgres';

// Repositorio del módulo de recordatorios: ruteo/actualizaciones del webhook y
// consultas de estadísticas. Las funciones de tenant reciben el `Sql` del pool
// del tenant (timezone Argentina a nivel de conexión, por eso los ::date
// resuelven en hora local); el índice global se consulta con el pool public.

// ─── Ruteo del webhook (wamid → tenant) ───────────────────────────────────────

export async function findTenantSchemaByMessageId(
  globalSql: Sql,
  waMessageId: string,
): Promise<string | null> {
  const rows = await globalSql<{ tenantSchema: string }[]>`
    SELECT tenant_schema AS "tenantSchema"
    FROM whatsapp_message_index
    WHERE wa_message_id = ${waMessageId}
  `;
  return rows[0]?.tenantSchema ?? null;
}

// ─── Estados de entrega ───────────────────────────────────────────────────────

export type DeliveryStatus = 'delivered' | 'read' | 'failed';

// Meta puede entregar eventos fuera de orden (un `read` antes que su
// `delivered`): solo se permite avanzar de estado, nunca retroceder.
const STATUS_UPGRADES: Record<DeliveryStatus, string[]> = {
  delivered: ['sent'],
  read: ['sent', 'delivered'],
  failed: ['sent', 'delivered', 'read'],
};

export async function updateMessageStatus(
  client: Sql,
  waMessageId: string,
  status: DeliveryStatus,
  errorCode: number | null,
): Promise<void> {
  await client`
    UPDATE reminder_messages
    SET status = ${status}, error_code = COALESCE(${errorCode}, error_code)
    WHERE wa_message_id = ${waMessageId} AND status = ANY(${STATUS_UPGRADES[status]})
  `;
}

// ─── Respuestas de botón ──────────────────────────────────────────────────────

export type ReminderResponse = 'confirmed' | 'declined';

// Aplica la respuesta del paciente. El payload del botón viene del teléfono,
// así que acá se re-valida todo: el turno tiene que existir, seguir esperado y
// estar en el futuro — un tap sobre un recordatorio viejo no toca nada.
// Devuelve false si el turno ya no es aplicable.
export async function applyReminderResponse(
  client: Sql,
  params: {
    appointmentId: string;
    response: ReminderResponse;
    /** wamid del recordatorio original (context.id del evento), si vino. */
    contextWamid: string | null;
  },
): Promise<boolean> {
  const updated = await client<{ id: string }[]>`
    UPDATE appointments
    SET confirmation_status = ${params.response}, confirmation_at = now()
    WHERE id = ${params.appointmentId}
      AND attendance = 'expected'
      AND datetime > now()
    RETURNING id
  `;
  if (updated.length === 0) return false;

  // Registra la respuesta en el mensaje que la originó (para estadísticas).
  // Con context.id se ubica exacto; si no vino, el último enviado del turno.
  if (params.contextWamid) {
    await client`
      UPDATE reminder_messages
      SET response = ${params.response}, responded_at = now()
      WHERE wa_message_id = ${params.contextWamid}
    `;
  } else {
    await client`
      UPDATE reminder_messages
      SET response = ${params.response}, responded_at = now()
      WHERE id = (
        SELECT id FROM reminder_messages
        WHERE appointment_id = ${params.appointmentId}
          AND NOT superseded
          AND wa_message_id IS NOT NULL
        ORDER BY created_at DESC
        LIMIT 1
      )
    `;
  }
  return true;
}

// ─── Estadísticas ─────────────────────────────────────────────────────────────

// Las filas skipped y superseded no cuentan: no representan mensajes que el
// paciente haya recibido (omitidos por diseño o invalidados por reprogramación).

export interface ReminderStatsRow {
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  confirmed: number;
  declined: number;
}

export async function getStats(client: Sql, from: string, to: string): Promise<ReminderStatsRow> {
  const rows = await client<[ReminderStatsRow]>`
    SELECT
      count(*) FILTER (WHERE status <> 'skipped')::int AS sent,
      count(*) FILTER (WHERE status IN ('delivered', 'read'))::int AS delivered,
      count(*) FILTER (WHERE status = 'read')::int AS read,
      count(*) FILTER (WHERE status = 'failed')::int AS failed,
      count(*) FILTER (WHERE response = 'confirmed')::int AS confirmed,
      count(*) FILTER (WHERE response = 'declined')::int AS declined
    FROM reminder_messages
    WHERE NOT superseded
      AND created_at::date >= ${from}
      AND created_at::date <= ${to}
  `;
  return rows[0] ?? { sent: 0, delivered: 0, read: 0, failed: 0, confirmed: 0, declined: 0 };
}

export interface ReminderMessageRow {
  id: string;
  createdAt: string;
  offsetHours: number;
  templateKey: string;
  phone: string;
  status: string;
  errorCode: number | null;
  response: string;
  respondedAt: string | null;
  appointmentId: string;
  appointmentDatetime: string;
  clientFirstName: string | null;
  clientLastName: string | null;
  treatmentName: string | null;
}

export async function listMessages(
  client: Sql,
  params: { from: string; to: string; page: number; pageSize: number },
): Promise<{ items: ReminderMessageRow[]; total: number }> {
  const offset = (params.page - 1) * params.pageSize;
  const [items, countRows] = await Promise.all([
    client<ReminderMessageRow[]>`
      SELECT
        rm.id,
        to_char(rm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
        rm.offset_hours AS "offsetHours",
        rm.template_key AS "templateKey",
        rm.phone,
        rm.status,
        rm.error_code AS "errorCode",
        rm.response,
        to_char(rm.responded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "respondedAt",
        a.id AS "appointmentId",
        to_char(a.datetime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "appointmentDatetime",
        c.first_name AS "clientFirstName",
        c.last_name AS "clientLastName",
        t.name AS "treatmentName"
      FROM reminder_messages rm
      JOIN appointments a ON a.id = rm.appointment_id
      LEFT JOIN clients c ON c.id = a.client_id
      LEFT JOIN treatments t ON t.id = a.treatment_id
      WHERE NOT rm.superseded
        AND rm.status <> 'skipped'
        AND rm.created_at::date >= ${params.from}
        AND rm.created_at::date <= ${params.to}
      ORDER BY rm.created_at DESC
      LIMIT ${params.pageSize} OFFSET ${offset}
    `,
    client<[{ total: number }]>`
      SELECT count(*)::int AS total
      FROM reminder_messages rm
      WHERE NOT rm.superseded
        AND rm.status <> 'skipped'
        AND rm.created_at::date >= ${params.from}
        AND rm.created_at::date <= ${params.to}
    `,
  ]);
  return { items, total: countRows[0]?.total ?? 0 };
}
