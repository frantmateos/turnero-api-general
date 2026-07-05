import type { Sql } from 'postgres';

// Repositorio del módulo de recordatorios: ruteo y actualizaciones del webhook.
// Las funciones de tenant reciben el `Sql` del pool del tenant; el índice
// global se consulta con el `sql` del pool public.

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
