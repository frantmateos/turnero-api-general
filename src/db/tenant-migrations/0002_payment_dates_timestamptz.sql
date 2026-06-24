-- Migrate payment date columns from timestamp (no timezone) to timestamptz.
-- Existing values are reinterpreted as America/Argentina/Buenos_Aires local time
-- and stored as UTC. This is safe: all timestamps were recorded by users in AR.
ALTER TABLE appointment_payments ALTER COLUMN date TYPE timestamptz USING date AT TIME ZONE 'America/Argentina/Buenos_Aires';
ALTER TABLE package_payments     ALTER COLUMN date TYPE timestamptz USING date AT TIME ZONE 'America/Argentina/Buenos_Aires';
ALTER TABLE sale_payments        ALTER COLUMN date TYPE timestamptz USING date AT TIME ZONE 'America/Argentina/Buenos_Aires';
ALTER TABLE product_sales        ALTER COLUMN date TYPE timestamptz USING date AT TIME ZONE 'America/Argentina/Buenos_Aires';
