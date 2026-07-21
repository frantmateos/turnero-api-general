import type { Sql } from 'postgres';

// Repositorio del job de recordatorios. Opera con el pool del tenant (search_path
// y timezone ya fijados a nivel de conexión), por eso recibe el `Sql` del tenant
// en vez del db global. Todas las fechas se interpretan en hora Argentina porque
// el pool del tenant tiene timezone = America/Argentina/Buenos_Aires.

export interface ReminderCandidate {
  id: string;
  /** ISO UTC (ej. 2026-07-04T18:00:00.000Z). El pool devuelve timestamptz como
   * texto, así que lo normalizamos a ISO en SQL para reconstruir un Date válido. */
  datetime: string;
  email: string;
  clientFirstName: string;
  treatmentName: string | null;
  employeeName: string | null;
}

// Turnos de MAÑANA (día calendario siguiente, hora local) que todavía no se
// recordaron, con paciente que tiene email y sigue esperado (no vino/ausente).
export async function findAppointmentsToRemind(client: Sql): Promise<ReminderCandidate[]> {
  return client<ReminderCandidate[]>`
    SELECT
      a.id,
      to_char(a.datetime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime,
      c.email,
      c.first_name AS "clientFirstName",
      t.name AS "treatmentName",
      e.first_name AS "employeeName"
    FROM appointments a
    JOIN clients c ON c.id = a.client_id
    LEFT JOIN treatments t ON t.id = a.treatment_id
    LEFT JOIN employees e ON e.id = a.employee_id
    WHERE a.attendance = 'expected'
      AND a.booking_status <> 'pending'
      AND a.cancelled_at IS NULL
      AND a.reminder_sent_at IS NULL
      AND c.email IS NOT NULL
      AND c.email <> ''
      AND c.deleted_at IS NULL
      AND a.datetime::date = CURRENT_DATE + 1
    ORDER BY a.datetime
  `;
}

// Reclama el envío de forma atómica: si otra corrida ya lo tomó, devuelve false
// y no se envía. Se hace ANTES de enviar para no duplicar mails.
export async function claimReminder(client: Sql, appointmentId: string): Promise<boolean> {
  const rows = await client<{ id: string }[]>`
    UPDATE appointments
    SET reminder_sent_at = now()
    WHERE id = ${appointmentId} AND reminder_sent_at IS NULL
    RETURNING id
  `;
  return rows.length > 0;
}

// Revierte el claim si el envío falla, para reintentar en la próxima corrida.
export async function unclaimReminder(client: Sql, appointmentId: string): Promise<void> {
  await client`
    UPDATE appointments SET reminder_sent_at = NULL WHERE id = ${appointmentId}
  `;
}

// Lee la config de notificaciones del tenant desde la tabla settings (KV).
export async function getNotificationSettings(client: Sql): Promise<{
  enabled: boolean;
  clinicName: string;
  replyTo: string | undefined;
}> {
  const rows = await client<{ key: string; value: string }[]>`
    SELECT key, value FROM settings
    WHERE key IN ('notifications_email_enabled', 'clinic_name', 'notification_reply_to')
  `;
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    enabled: map['notifications_email_enabled'] === 'true',
    clinicName: map['clinic_name'] ?? '',
    replyTo: map['notification_reply_to'] || undefined,
  };
}
