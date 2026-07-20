-- Auto-reserva modo "por profesional": horarios reales por empleada, elegibilidad
-- de tratamientos, excepciones (vacaciones/francos) y feriados/cierres de clínica.
-- Solo se usa cuando el tenant elige booking_capacity_mode = 'professional'; en
-- modo 'boxes' estas tablas quedan vacías y la disponibilidad usa camillas + el
-- horario de clínica de settings.

-- Horario semanal recurrente por empleada. Varias filas por (empleada, día)
-- permiten turnos partidos (ej. 09:00-13:00 y 16:00-20:00).
CREATE TABLE employee_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  -- 0 = domingo ... 6 = sábado (compatible con JS Date.getDay()).
  weekday integer NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employee_schedules_weekday_range CHECK (weekday BETWEEN 0 AND 6),
  CONSTRAINT employee_schedules_time_order CHECK (start_time < end_time)
);
CREATE INDEX idx_employee_schedules_employee ON employee_schedules (employee_id);

-- Excepciones por profesional: rango de fechas sin atención (vacaciones, francos).
-- Inclusivo en ambos extremos (start_date..end_date).
CREATE TABLE employee_time_off (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  start_date date NOT NULL,
  end_date date NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employee_time_off_date_order CHECK (start_date <= end_date)
);
CREATE INDEX idx_employee_time_off_employee ON employee_time_off (employee_id);

-- Elegibilidad: qué tratamientos hace cada empleada. En modo professional, la
-- disponibilidad de un tratamiento se calcula solo sobre las empleadas elegibles.
CREATE TABLE employee_treatments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  treatment_id uuid NOT NULL REFERENCES treatments(id) ON DELETE CASCADE,
  CONSTRAINT employee_treatments_unique UNIQUE (employee_id, treatment_id)
);
CREATE INDEX idx_employee_treatments_treatment ON employee_treatments (treatment_id);

-- Feriados / cierres a nivel clínica (aplica a ambos modos de capacidad).
CREATE TABLE clinic_closed_dates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date date NOT NULL UNIQUE,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
