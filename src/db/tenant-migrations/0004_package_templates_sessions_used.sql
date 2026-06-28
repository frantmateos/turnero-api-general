-- Per-treatment session counter
ALTER TABLE package_treatments
  ADD COLUMN IF NOT EXISTS sessions_used integer NOT NULL DEFAULT 0;

-- Backfill sessions_used from existing present appointments
UPDATE package_treatments pt
SET sessions_used = (
  SELECT COUNT(*)::integer
  FROM appointments a
  WHERE a.package_id = pt.package_id
    AND a.treatment_id = pt.treatment_id
    AND a.attendance = 'present'
);

-- FK from appointment to the specific package_treatment row consumed
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS package_treatment_id uuid
    REFERENCES package_treatments(id);

-- Backfill package_treatment_id for existing package-linked appointments
UPDATE appointments a
SET package_treatment_id = pt.id
FROM package_treatments pt
WHERE a.package_id = pt.package_id
  AND a.treatment_id = pt.treatment_id
  AND a.package_id IS NOT NULL;

-- Template catalog (tenant-level, reusable)
CREATE TABLE IF NOT EXISTS package_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text,
  base_price numeric(10, 2),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamp NOT NULL DEFAULT now(),
  deleted_at timestamp
);

CREATE TABLE IF NOT EXISTS package_template_treatments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_template_id uuid NOT NULL REFERENCES package_templates(id),
  treatment_id uuid NOT NULL REFERENCES treatments(id),
  sessions_count integer NOT NULL
);
