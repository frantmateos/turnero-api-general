-- Catálogo de productos de la página pública de reservas (vitrina). Es distinto
-- de la tabla `products` (inventario/POS: stock, marca, sin descripción ni foto):
-- acá cada ítem es una tarjeta pública con imagen, descripción corta y precio
-- opcional, con CTA "Consultar por WhatsApp". Sin carrito ni checkout.
--
-- Tabla nueva → segura sobre datos históricos (no hay backfill). Queda preparada
-- para una fase futura "agregar al turno" (join appointment_products) sin migrar
-- de nuevo: `catalog_products.id` es la clave estable a referenciar.
CREATE TABLE IF NOT EXISTS catalog_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text,
  price numeric(10, 2),                -- NULL = "Consultar precio"
  image_url text,                      -- object storage (Railway Bucket)
  active boolean NOT NULL DEFAULT true, -- toggle de vitrina (soft delete)
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Listado público: filtra activos y ordena por sort_order.
CREATE INDEX IF NOT EXISTS catalog_products_active_sort_idx
  ON catalog_products (active, sort_order);
