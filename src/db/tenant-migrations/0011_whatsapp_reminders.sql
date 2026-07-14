-- Recordatorios por WhatsApp: una fila por mensaje enviado (o marcado como
-- omitido). Es a la vez el claim de idempotencia del motor de envío y la
-- fuente de las estadísticas. `superseded` invalida filas cuando el turno se
-- reprograma: el índice único parcial permite re-enviar para la fecha nueva.
CREATE TABLE reminder_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  offset_hours integer NOT NULL,
  template_key text NOT NULL,
  phone text NOT NULL,
  wa_message_id text,
  -- sent | delivered | read | failed | skipped
  status text NOT NULL DEFAULT 'sent',
  error_code integer,
  -- none | confirmed | declined
  response text NOT NULL DEFAULT 'none',
  responded_at timestamptz,
  superseded boolean NOT NULL DEFAULT false,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uniq_reminder_messages_appt_offset
  ON reminder_messages (appointment_id, offset_hours) WHERE NOT superseded;
-- El webhook actualiza estado/respuesta buscando por wamid.
CREATE INDEX idx_reminder_messages_wa_message_id ON reminder_messages (wa_message_id);
-- Las estadísticas filtran por rango de fechas.
CREATE INDEX idx_reminder_messages_created_at ON reminder_messages (created_at);

-- Respuesta del paciente al recordatorio, denormalizada en el turno para que
-- la agenda la muestre sin JOIN. none | confirmed | declined.
ALTER TABLE appointments ADD COLUMN confirmation_status text NOT NULL DEFAULT 'none';
ALTER TABLE appointments ADD COLUMN confirmation_at timestamptz;
