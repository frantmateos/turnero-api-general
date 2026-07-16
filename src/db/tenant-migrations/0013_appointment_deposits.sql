-- Señas / depósitos anticipados (pre-paid appointments).
-- Idempotente (IF NOT EXISTS) porque la DB local está adelantada respecto a la
-- rama y los tenants pueden estar en distinto estado.

-- Estado de la seña denormalizado en el turno, para que la agenda lo muestre sin
-- JOIN. none | pending | paid | refunded | expired
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS deposit_status text NOT NULL DEFAULT 'none';
-- Monto de seña esperado para este turno (según política al momento de crearlo).
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS deposit_amount numeric(10, 2);

-- Override de seña por tratamiento (pisa la política global de la clínica).
-- deposit_mode: NULL = heredar política global; fixed | percent | full
ALTER TABLE treatments ADD COLUMN IF NOT EXISTS deposit_mode text;
-- Valor asociado al modo: monto en 'fixed', porcentaje (0-100) en 'percent'.
ALTER TABLE treatments ADD COLUMN IF NOT EXISTS deposit_value numeric(10, 2);

-- Ciclo de vida de cada intento de cobro de seña. Una fila por seña generada.
-- La plata cae en la cuenta MP del tenant (OAuth Connect); acá solo se rastrea.
CREATE TABLE IF NOT EXISTS appointment_deposits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  -- mercadopago | transfer | cash
  provider text NOT NULL,
  amount numeric(10, 2) NOT NULL,
  -- pending | approved | rejected | expired | cancelled | refunded
  status text NOT NULL DEFAULT 'pending',
  -- Referencias de MercadoPago (sólo provider='mercadopago').
  mp_preference_id text,
  mp_payment_id text,
  -- external_reference que viaja en la preference y vuelve en el webhook:
  -- formato "<tenantSchema>:<depositId>" para rutear el pago sin contexto.
  external_reference text UNIQUE,
  init_point text,
  expires_at timestamptz,
  paid_at timestamptz,
  refunded_at timestamptz,
  refund_amount numeric(10, 2),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_appointment_deposits_appointment_id ON appointment_deposits (appointment_id);
CREATE INDEX IF NOT EXISTS idx_appointment_deposits_mp_payment_id ON appointment_deposits (mp_payment_id);
CREATE INDEX IF NOT EXISTS idx_appointment_deposits_status ON appointment_deposits (status);
