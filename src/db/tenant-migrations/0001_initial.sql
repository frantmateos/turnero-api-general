CREATE TABLE IF NOT EXISTS employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name text NOT NULL,
  last_name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  color text,
  shift text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS treatments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text,
  duration_minutes integer NOT NULL DEFAULT 60,
  price numeric(10,2) NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name text NOT NULL,
  last_name text NOT NULL,
  phone text,
  email text,
  birth_date date,
  notes text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  name text NOT NULL DEFAULT '',
  total_sessions integer NOT NULL,
  used_sessions integer NOT NULL DEFAULT 0,
  total_price numeric(10,2) NOT NULL,
  payment_mode text NOT NULL DEFAULT 'full_payment',
  purchase_date date NOT NULL DEFAULT CURRENT_DATE,
  active boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS package_treatments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id uuid NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  treatment_id uuid NOT NULL REFERENCES treatments(id),
  UNIQUE(package_id, treatment_id)
);

CREATE TABLE IF NOT EXISTS appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid REFERENCES clients(id),
  treatment_id uuid NOT NULL REFERENCES treatments(id),
  employee_id uuid REFERENCES employees(id),
  package_id uuid REFERENCES packages(id),
  room integer NOT NULL,
  datetime timestamptz NOT NULL,
  duration_minutes integer NOT NULL,
  attendance text NOT NULL DEFAULT 'expected',
  payment_status text NOT NULL DEFAULT 'unpaid',
  amount_paid numeric(10,2) NOT NULL DEFAULT 0,
  price numeric(10,2),
  notes text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS appointment_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id uuid NOT NULL REFERENCES appointments(id),
  amount numeric(10,2) NOT NULL,
  method text NOT NULL,
  status text NOT NULL DEFAULT 'paid',
  date timestamp NOT NULL DEFAULT now(),
  notes text
);

CREATE TABLE IF NOT EXISTS package_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id uuid NOT NULL REFERENCES packages(id),
  amount numeric(10,2) NOT NULL,
  method text NOT NULL,
  date timestamp NOT NULL DEFAULT now(),
  notes text
);

CREATE TABLE IF NOT EXISTS products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  brand text,
  price numeric(10,2) NOT NULL,
  stock integer NOT NULL DEFAULT 0,
  min_stock integer NOT NULL DEFAULT 5,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS product_sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid REFERENCES clients(id),
  product_id uuid NOT NULL REFERENCES products(id),
  quantity integer NOT NULL DEFAULT 1,
  unit_price numeric(10,2) NOT NULL,
  payment_method text,
  payment_status text NOT NULL DEFAULT 'paid',
  amount_paid numeric(10,2) NOT NULL DEFAULT 0,
  date timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sale_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL REFERENCES product_sales(id),
  amount numeric(10,2) NOT NULL,
  method text NOT NULL,
  date timestamp NOT NULL DEFAULT now(),
  notes text
);

CREATE TABLE IF NOT EXISTS cash_registers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date date UNIQUE NOT NULL,
  opening_balance numeric(10,2) NOT NULL DEFAULT 0,
  closing_balance numeric(10,2),
  closed boolean NOT NULL DEFAULT false,
  opening_notes text,
  closing_notes text,
  opened_by_id uuid,
  closed_by_id uuid,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text UNIQUE NOT NULL,
  value text NOT NULL,
  description text
);

CREATE TABLE IF NOT EXISTS cash_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cash_register_id uuid NOT NULL REFERENCES cash_registers(id),
  type text NOT NULL,
  amount numeric(10,2) NOT NULL,
  description text NOT NULL,
  recorded_by_id uuid,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_appointment_payments_appointment_id ON appointment_payments (appointment_id);
CREATE INDEX IF NOT EXISTS idx_appointment_payments_date ON appointment_payments (date);
CREATE INDEX IF NOT EXISTS idx_package_payments_package_id ON package_payments (package_id);
CREATE INDEX IF NOT EXISTS idx_package_payments_date ON package_payments (date);
CREATE INDEX IF NOT EXISTS idx_sale_payments_sale_id ON sale_payments (sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_payments_date ON sale_payments (date);
CREATE INDEX IF NOT EXISTS idx_appointments_datetime ON appointments (datetime);
CREATE INDEX IF NOT EXISTS idx_appointments_client_id ON appointments (client_id);
CREATE INDEX IF NOT EXISTS idx_appointments_employee_id ON appointments (employee_id);
CREATE INDEX IF NOT EXISTS idx_appointments_treatment_id ON appointments (treatment_id);
CREATE INDEX IF NOT EXISTS idx_appointments_room_datetime ON appointments (room, datetime);
CREATE INDEX IF NOT EXISTS idx_appointments_present_datetime ON appointments (datetime) WHERE attendance = 'present';
CREATE INDEX IF NOT EXISTS idx_product_sales_date ON product_sales (date);
CREATE INDEX IF NOT EXISTS idx_product_sales_client_id ON product_sales (client_id);
CREATE INDEX IF NOT EXISTS idx_product_sales_product_id ON product_sales (product_id);
CREATE INDEX IF NOT EXISTS idx_packages_client_id ON packages (client_id);
CREATE INDEX IF NOT EXISTS idx_package_treatments_package_id ON package_treatments (package_id);
CREATE INDEX IF NOT EXISTS idx_appointments_package_id ON appointments (package_id);
CREATE INDEX IF NOT EXISTS idx_cash_expenses_cash_register_id ON cash_expenses (cash_register_id);
CREATE INDEX IF NOT EXISTS idx_cash_registers_date ON cash_registers (date);
CREATE INDEX IF NOT EXISTS idx_appointments_pending_payment ON appointments (payment_status) WHERE attendance = 'present';
CREATE INDEX IF NOT EXISTS idx_package_treatments_treatment_id ON package_treatments (treatment_id);
