-- Optional stock control per product. Existing products keep stock control on,
-- preserving current behaviour.
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS track_stock boolean NOT NULL DEFAULT true;
