-- oxy:deploy-phase=pre
-- The palette each colour a person saves solves to (Bloom's paint engine, at write time):
-- its CSS variables per scheme, so a profile or a theme is drawn on its first frame with no
-- solving in the browser. One row per colour and engine version (a new engine re-solves).
CREATE TABLE IF NOT EXISTS "color_palettes" (
  "color" text NOT NULL,
  "engine" text NOT NULL,
  "palette" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "color_palettes_pkey" PRIMARY KEY ("color", "engine"),
  CONSTRAINT "color_palettes_palette_check" CHECK (jsonb_typeof("palette") = 'object')
);
