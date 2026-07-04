-- Marca cuándo se envió el recordatorio por email de un turno (idempotencia del
-- job de recordatorios). NULL = todavía no se envió.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS reminder_sent_at timestamptz;
