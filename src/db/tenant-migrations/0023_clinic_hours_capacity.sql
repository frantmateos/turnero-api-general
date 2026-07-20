-- Capacidad por franja de atención (modo boxes): cuántos turnos en paralelo se
-- permiten en cada ventana del horario de la clínica. Ej.: mañana 3, tarde 4.
-- `capacity` NULL = sin límite propio de la franja → usa la cantidad de boxes
-- (comportamiento anterior; segura sobre datos históricos, todas quedan NULL).
ALTER TABLE clinic_hours ADD COLUMN capacity integer;
ALTER TABLE clinic_hours
  ADD CONSTRAINT clinic_hours_capacity_positive
  CHECK (capacity IS NULL OR capacity >= 1);
