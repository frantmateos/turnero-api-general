-- Límite de turnos en paralelo POR SERVICIO (ej.: "Depilación láser" máx 2 a la
-- vez porque hay 2 equipos de láser). Es una propiedad del servicio, no de la
-- camilla: modela el cuello de botella del aparato/recurso propio del servicio.
--
-- `max_concurrent` NULL = sin límite propio (el servicio solo queda acotado por
-- las camillas disponibles). >= 1 = tope explícito.
ALTER TABLE treatments ADD COLUMN max_concurrent integer;
ALTER TABLE treatments
  ADD CONSTRAINT treatments_max_concurrent_positive
  CHECK (max_concurrent IS NULL OR max_concurrent >= 1);

-- Índice de "cupo" del servicio que ocupa cada turno (1..max_concurrent). NULL
-- cuando el servicio no tiene límite (o para turnos previos a esta feature). El
-- motor de reservas asigna el cupo libre más bajo; el exclusion constraint de
-- abajo garantiza a nivel DB que no haya dos turnos del MISMO servicio en el
-- MISMO cupo solapados en el tiempo → tope real aun con reservas simultáneas
-- (mismo patrón que `room` + `appts_no_room_overlap`).
ALTER TABLE appointments ADD COLUMN service_unit_index integer;

-- Reusa la función IMMUTABLE `appt_range(ts, mins)` creada en 0013 (en el schema
-- del tenant). Como todos los turnos existentes quedan con service_unit_index
-- NULL, el constraint no puede fallar por datos históricos (no hay dry-run que
-- abortar): solo participan los turnos que la nueva lógica marque.
ALTER TABLE appointments
  ADD CONSTRAINT appts_no_service_overlap
  EXCLUDE USING gist (
    treatment_id WITH =,
    service_unit_index WITH =,
    appt_range(datetime, duration_minutes) WITH &&
  )
  WHERE (service_unit_index IS NOT NULL AND attendance <> 'absent');
