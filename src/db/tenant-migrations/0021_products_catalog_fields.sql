-- La vitrina pública de la página de reservas reutiliza los productos que el
-- consultorio ya carga en Ventas/Productos (no una tabla aparte). Descartamos la
-- tabla `catalog_products` de la 0020 y sumamos a `products` los campos de
-- vitrina: descripción, imagen y un flag de visibilidad pública.
--
-- `show_in_catalog` default false: nada del inventario interno se expone en la
-- página pública hasta que el consultorio lo marque explícitamente.
DROP TABLE IF EXISTS catalog_products;

ALTER TABLE products ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS show_in_catalog boolean NOT NULL DEFAULT false;

-- Listado público: filtra los productos visibles en la vitrina.
CREATE INDEX IF NOT EXISTS products_show_in_catalog_idx
  ON products (show_in_catalog)
  WHERE show_in_catalog;
