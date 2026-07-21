-- Soft-cancel de turnos. `cancelled_at` marca un turno cancelado, que es DISTINTO
-- de `attendance = 'absent'` (eso es un no-show y cuenta para el auto-bloqueo del
-- paciente). Un turno cancelado sale de la agenda activa y LIBERA su cupo, pero
-- conserva el registro y una eventual seña ya cobrada como ingreso de la clínica.
ALTER TABLE appointments ADD COLUMN cancelled_at timestamptz;

-- Recreamos los dos exclusion constraints agregando `cancelled_at IS NULL`: un
-- turno cancelado no debe ocupar cupo (ni de camilla ni de servicio), igual que
-- ya pasa con los ausentes. `appt_range(ts, mins)` fue creada en 0013.
ALTER TABLE appointments DROP CONSTRAINT appts_no_room_overlap;
ALTER TABLE appointments
  ADD CONSTRAINT appts_no_room_overlap
  EXCLUDE USING gist (
    room WITH =,
    appt_range(datetime, duration_minutes) WITH &&
  )
  WHERE (attendance <> 'absent' AND cancelled_at IS NULL);

ALTER TABLE appointments DROP CONSTRAINT appts_no_service_overlap;
ALTER TABLE appointments
  ADD CONSTRAINT appts_no_service_overlap
  EXCLUDE USING gist (
    treatment_id WITH =,
    service_unit_index WITH =,
    appt_range(datetime, duration_minutes) WITH &&
  )
  WHERE (service_unit_index IS NOT NULL AND attendance <> 'absent' AND cancelled_at IS NULL);

-- La agenda lista solo turnos activos (no cancelados).
CREATE INDEX idx_appointments_active ON appointments (datetime) WHERE cancelled_at IS NULL;
