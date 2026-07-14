-- reminder_messages.created_at quedó como timestamp naive (olvido en la
-- migración 0011: responded_at y confirmation_at sí son timestamptz). Como la
-- conexión corre con timezone Argentina, el valor guardado ya es la hora
-- local correcta pero sin marca de zona, y el SELECT (que hace
-- AT TIME ZONE 'UTC' asumiendo timestamptz) lo interpretaba mal, corriendo el
-- horario mostrado -6hs. El USING reinterpreta los valores existentes como
-- ART explícitamente para no perder ni corromper el histórico.
ALTER TABLE reminder_messages
  ALTER COLUMN created_at TYPE timestamptz
  USING created_at AT TIME ZONE 'America/Argentina/Buenos_Aires';
