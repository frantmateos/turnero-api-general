-- Harden package_template_treatments: one row per (template, treatment) and
-- cascade deletes from the parent template so composition edits/removals are clean.

-- Drop duplicate (template, treatment) rows that would block the unique constraint,
-- keeping the lowest id.
DELETE FROM package_template_treatments a
USING package_template_treatments b
WHERE a.package_template_id = b.package_template_id
  AND a.treatment_id = b.treatment_id
  AND a.id > b.id;

-- Unique (package_template_id, treatment_id). Short, stable name to stay within
-- Postgres' 63-char identifier limit (avoids silent truncation).
-- Filter by current_schema() so multi-tenant runs don't see another tenant's constraint.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE c.conname = 'pkg_tpl_treatments_template_treatment_unique'
      AND n.nspname = current_schema()
  ) THEN
    ALTER TABLE package_template_treatments
      ADD CONSTRAINT pkg_tpl_treatments_template_treatment_unique
      UNIQUE (package_template_id, treatment_id);
  END IF;
END $$;

-- Recreate the FK to package_templates with ON DELETE CASCADE
DO $$
DECLARE
  fk_name text;
BEGIN
  SELECT conname INTO fk_name
  FROM pg_constraint
  WHERE conrelid = 'package_template_treatments'::regclass
    AND contype = 'f'
    AND confrelid = 'package_templates'::regclass;

  IF fk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE package_template_treatments DROP CONSTRAINT %I', fk_name);
  END IF;

  ALTER TABLE package_template_treatments
    ADD CONSTRAINT package_template_treatments_package_template_id_fkey
    FOREIGN KEY (package_template_id)
    REFERENCES package_templates(id) ON DELETE CASCADE;
END $$;
