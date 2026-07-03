-- Índices de rendimiento + limpieza de redundantes.
-- Se ejecuta con search_path = <schema_tenant>, public.

-- pg_trgm habilita índices GIN para búsquedas ILIKE '%term%'. Extensión a nivel
-- base de datos, objetos en public (siempre presente en el search_path de todos
-- los tenants). El advisory lock serializa la creación entre migraciones
-- concurrentes de distintos schemas: IF NOT EXISTS no protege contra la
-- carrera y dos CREATE EXTENSION simultáneos chocan en el catálogo.
SELECT pg_advisory_xact_lock(hashtext('install_pg_trgm'));
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- Probe NOT EXISTS de replacePackageTreatmentsWithCount y FKs al borrar
-- package_treatments: sin esto es un seq scan de appointments bajo lock.
CREATE INDEX IF NOT EXISTS idx_appointments_package_treatment_id
  ON appointments (package_treatment_id) WHERE package_treatment_id IS NOT NULL;

-- /sales/pending filtra solo por payment_status: índice parcial chico (el set
-- pendiente es acotado) que también sirve a los conteos de caja.
CREATE INDEX IF NOT EXISTS idx_product_sales_pending
  ON product_sales (date) WHERE payment_status IN ('pending', 'partial');

-- Búsqueda de clientes con ILIKE '%term%' (leading wildcard): un GIN trgm por
-- columna consultada; Postgres los combina con BitmapOr.
CREATE INDEX IF NOT EXISTS idx_clients_first_name_trgm
  ON clients USING gin (first_name public.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_clients_last_name_trgm
  ON clients USING gin (last_name public.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_clients_phone_trgm
  ON clients USING gin (phone public.gin_trgm_ops);

-- Listado de clientes sin término de búsqueda: ORDER BY last_name, first_name
-- sobre los no borrados sale directo del índice.
CREATE INDEX IF NOT EXISTS idx_clients_active_name
  ON clients (last_name, first_name) WHERE deleted_at IS NULL;

-- Redundante: cash_registers.date ya tiene índice por su constraint UNIQUE.
DROP INDEX IF EXISTS idx_cash_registers_date;
