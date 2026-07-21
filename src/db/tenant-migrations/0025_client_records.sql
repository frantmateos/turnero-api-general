-- Ficha clínica configurable por tenant (anamnesis). Dos tablas nuevas → seguras
-- sobre datos históricos (sin backfill). La "plantilla" define secciones y campos
-- (JSONB); cada cliente guarda sus respuestas keyeadas por field.key. Un único
-- template activo por tenant (índice único parcial). Ver módulo client-records.
-- DATO SENSIBLE DE SALUD (Ley 25.326): acceso restringido al staff autenticado.

CREATE TABLE IF NOT EXISTS client_record_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  source_preset text,                                  -- preset de origen (NULL si se armó desde cero)
  schema jsonb NOT NULL DEFAULT '{"sections":[]}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- A lo sumo un template activo por tenant: todas las filas activas comparten el
-- valor `true`, así que un único índice sobre esa columna las restringe a una.
CREATE UNIQUE INDEX IF NOT EXISTS client_record_templates_one_active_idx
  ON client_record_templates (is_active) WHERE is_active;

CREATE TABLE IF NOT EXISTS client_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL UNIQUE REFERENCES clients(id) ON DELETE CASCADE,
  -- El template vive; borrarlo no debe perder las respuestas ya cargadas.
  template_id uuid REFERENCES client_record_templates(id) ON DELETE SET NULL,
  template_version integer,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,             -- respuestas por field.key
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid                                      -- user UUID (schema global, sin FK)
);
CREATE INDEX IF NOT EXISTS client_records_client_idx ON client_records (client_id);
