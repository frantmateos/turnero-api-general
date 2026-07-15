-- Auto-reserva v2: motor unificado por servicio + horario semanal + bloqueo.

-- Whitelist de camillas por servicio (modo unificado). Vacío para un servicio =
-- todas las camillas habilitadas. Permite "radiofrecuencia solo en camilla 2 y 3".
CREATE TABLE treatment_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  treatment_id uuid NOT NULL REFERENCES treatments(id) ON DELETE CASCADE,
  room integer NOT NULL,
  CONSTRAINT treatment_rooms_unique UNIQUE (treatment_id, room)
);
CREATE INDEX idx_treatment_rooms_treatment ON treatment_rooms (treatment_id);

-- Horario semanal de atención de la clínica (para el motor de auto-reserva).
-- Sin fila para un weekday = cerrado ese día. Varias filas por día = turnos
-- partidos. weekday 0=domingo..6=sábado (JS getDay). La agenda sigue usando
-- schedule_start/end de settings; esto es solo para la disponibilidad online.
CREATE TABLE clinic_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  weekday integer NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  CONSTRAINT clinic_hours_weekday_range CHECK (weekday BETWEEN 0 AND 6),
  CONSTRAINT clinic_hours_time_order CHECK (start_time < end_time)
);
CREATE INDEX idx_clinic_hours_weekday ON clinic_hours (weekday);

-- Bloqueo de una paciente del booking online (anti no-show, sin tarjeta).
ALTER TABLE clients ADD COLUMN blocked_from_booking boolean NOT NULL DEFAULT false;
