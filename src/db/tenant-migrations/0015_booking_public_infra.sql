-- Infraestructura de las rutas públicas de auto-reserva: holds efímeros, OTP,
-- tokens de autogestión y registro de consentimiento.

-- Reserva efímera del slot mientras la paciente completa el OTP. Evita que dos
-- personas tomen el mismo horario "al mismo tiempo" durante el checkout. La
-- disponibilidad resta holds no vencidos. Un job purga los vencidos. Al
-- confirmarse el turno, el hold se borra en la misma transacción del insert.
CREATE TABLE booking_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- room y employee resueltos por el motor de disponibilidad al crear el hold.
  room integer,
  employee_id uuid REFERENCES employees(id) ON DELETE CASCADE,
  datetime timestamptz NOT NULL,
  duration_minutes integer NOT NULL,
  expires_at timestamptz NOT NULL,
  -- El hold es también la sesión de reserva: se marca verified tras el OTP y se
  -- guarda el sha256 del token opaco que autoriza el POST final del turno.
  verified boolean NOT NULL DEFAULT false,
  token_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_booking_holds_expires_at ON booking_holds (expires_at);
CREATE INDEX idx_booking_holds_datetime ON booking_holds (datetime);

-- Desafío OTP por WhatsApp. Se guarda solo el sha256 del código (nunca el plano).
-- TTL corto (~10 min). `attempts` acota fuerza bruta. `consumed_at` marca el
-- verify exitoso (single-use).
CREATE TABLE booking_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- teléfono normalizado E.164 (sin '+'), destinatario del OTP.
  phone text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_booking_verifications_phone ON booking_verifications (phone);
CREATE INDEX idx_booking_verifications_expires_at ON booking_verifications (expires_at);

-- Token de autogestión (cancelar/reprogramar sin login) enviado en la
-- confirmación. Igual que refresh_tokens: solo se persiste el sha256 del token
-- opaco. Una fila por turno auto-reservado.
CREATE TABLE booking_manage_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_booking_manage_tokens_appointment ON booking_manage_tokens (appointment_id);

-- Registro de consentimiento (Ley 25.326 — dato sensible de salud). Prueba de
-- que la paciente aceptó el tratamiento de sus datos, con versión del texto y
-- metadata de auditoría.
CREATE TABLE booking_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL,
  client_id uuid REFERENCES clients(id) ON DELETE SET NULL,
  consent_version text NOT NULL,
  consent_text text NOT NULL,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
