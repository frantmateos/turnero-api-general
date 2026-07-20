-- Módulos de contenido de la página pública de reservas: equipo, galería y
-- reseñas. Tres tablas nuevas → seguras sobre datos históricos (sin backfill).
-- Cada una con sort_order para orden manual. "Sobre nosotros" y FAQ NO viven acá:
-- son escalares en el KV `settings` (booking_about_text, booking_faq).

-- Fase 4 — Equipo / profesional a cargo
CREATE TABLE IF NOT EXISTS team_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  role text,               -- especialidad / matrícula
  bio text,                -- 1-3 líneas
  photo_url text,
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS team_members_active_sort_idx
  ON team_members (active, sort_order);

-- Fase 5 — Galería de fotos reales del espacio/trabajos
CREATE TABLE IF NOT EXISTS gallery_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  image_url text NOT NULL,
  caption text,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gallery_images_sort_idx
  ON gallery_images (sort_order);

-- Fase 6 — Reseñas / testimonios cargados a mano por el tenant.
-- `rating` y `source` quedan preparados para un futuro sync con Google Business
-- Profile (NO implementado en esta fase).
CREATE TABLE IF NOT EXISTS testimonials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_name text NOT NULL,
  text text NOT NULL,
  photo_url text,
  rating integer,
  source text NOT NULL DEFAULT 'manual',
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT testimonials_rating_range CHECK (rating IS NULL OR (rating >= 1 AND rating <= 5))
);
CREATE INDEX IF NOT EXISTS testimonials_active_sort_idx
  ON testimonials (active, sort_order);
