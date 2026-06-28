-- packages: add status and soft-delete support
ALTER TABLE packages
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS deleted_at timestamp;

-- Sync status with existing active flag
UPDATE packages SET status = CASE
  WHEN active = false THEN 'completed'
  ELSE 'active'
END;

-- package_treatments: add per-treatment session count
ALTER TABLE package_treatments
  ADD COLUMN IF NOT EXISTS sessions_count integer NOT NULL DEFAULT 1;

-- package_payments: add registered_by for audit trail
ALTER TABLE package_payments
  ADD COLUMN IF NOT EXISTS registered_by uuid;
