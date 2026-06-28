-- Fix: migration 0005 checked pg_constraint without schema filtering, so in
-- multi-tenant deployments only the first tenant got the unique constraint.
-- This adds it to any tenant schema that is still missing it.

DO $$
BEGIN
  -- Deduplicate first in case duplicates accumulated while the constraint was absent.
  DELETE FROM package_template_treatments a
  USING package_template_treatments b
  WHERE a.package_template_id = b.package_template_id
    AND a.treatment_id = b.treatment_id
    AND a.id > b.id;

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
