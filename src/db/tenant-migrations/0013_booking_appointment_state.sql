-- Auto-reserva (self-booking): estado del turno + protección de doble-booking.
--
-- `source` distingue turnos cargados por el staff de los auto-reservados por la
-- paciente. `booking_status` maneja el flujo "solicitud a aprobar": los turnos
-- auto-reservados nacen 'pending' y el staff los aprueba/rechaza. Todo lo creado
-- por el staff queda 'approved' por default (sin cambios de comportamiento).
ALTER TABLE appointments ADD COLUMN source text NOT NULL DEFAULT 'staff';
-- pending | approved | rejected
ALTER TABLE appointments ADD COLUMN booking_status text NOT NULL DEFAULT 'approved';

-- Guard autoritativo contra doble-booking de camilla a nivel DB. Hasta ahora el
-- único control era el chequeo hasOverlap en la app (check-then-insert), que es
-- race-prone: dos reservas públicas simultáneas podían tomar la misma camilla.
-- El exclusion constraint lo vuelve imposible: Postgres rechaza el segundo insert.
-- Solo cubre `room` (NO employee_id): la app ya garantiza no-solapamiento por
-- camilla, así que este constraint es consistente con los datos existentes. Un
-- constraint por profesional rompería el uso legítimo actual (una empleada con
-- turnos simultáneos en camillas distintas); la disponibilidad por profesional
-- se valida a nivel aplicación en el motor de reservas.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;

-- Diagnóstico defensivo: si hay solapamientos históricos por camilla (datos
-- sucios previos al chequeo de la app), el ADD CONSTRAINT fallaría con un error
-- críptico. Abortamos con un mensaje accionable y el conteo exacto.
DO $$
DECLARE
  overlap_count integer;
BEGIN
  SELECT count(*) INTO overlap_count
  FROM appointments a
  JOIN appointments b
    ON a.room = b.room
   AND a.id < b.id
   AND a.attendance <> 'absent'
   AND b.attendance <> 'absent'
   AND tstzrange(a.datetime, a.datetime + make_interval(mins => a.duration_minutes))
       && tstzrange(b.datetime, b.datetime + make_interval(mins => b.duration_minutes));

  IF overlap_count > 0 THEN
    RAISE EXCEPTION 'No se puede crear el exclusion constraint: hay % pares de turnos que se solapan en la misma camilla. Resolver los solapamientos antes de aplicar esta migración.', overlap_count;
  END IF;
END $$;

-- Postgres exige que las funciones en la expresión de un índice sean IMMUTABLE.
-- `timestamptz + interval` no está marcado como tal, así que envolvemos el
-- cálculo del rango en una función IMMUTABLE (el valor SÍ es determinístico).
-- Se crea en el schema del tenant (sin calificar → primer search_path).
CREATE OR REPLACE FUNCTION appt_range(ts timestamptz, mins integer)
  RETURNS tstzrange
  LANGUAGE sql
  IMMUTABLE
AS $$ SELECT tstzrange(ts, ts + make_interval(mins => mins)) $$;

ALTER TABLE appointments
  ADD CONSTRAINT appts_no_room_overlap
  EXCLUDE USING gist (
    room WITH =,
    appt_range(datetime, duration_minutes) WITH &&
  )
  WHERE (attendance <> 'absent');

-- La agenda filtra las solicitudes pendientes de auto-reserva.
CREATE INDEX idx_appointments_booking_status ON appointments (booking_status)
  WHERE booking_status <> 'approved';
