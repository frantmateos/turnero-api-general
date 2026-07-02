-- Soft delete for clients: deleted clients disappear from lists and search but
-- keep their FK references (appointments, packages, sales) intact for reports.
ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS deleted_at timestamp;
