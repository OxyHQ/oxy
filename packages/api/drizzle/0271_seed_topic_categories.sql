-- oxy:deploy-phase=pre
--
-- PRE: data only, no schema change, so the previous image is unaffected.
--
-- The editorial category taxonomy (ADR 0060, decision 1). `GET /topics/categories`
-- reads `type = 'category'` rows, and production had none, so every product's
-- topic picker (Mention's /welcome) rendered an empty grid.
--
-- Idempotent: a topic that already carries one of these names (the classifier
-- creates plain topics such as `music`) is PROMOTED to a category and reactivated
-- rather than skipped, which is what leaves the category present on every
-- database. Its display name, description and aliases are left as they are; the
-- Spanish translation is only added when the row has none for `es`. Ids come from
-- `gen_random_uuid()::text`, as in 0016's seed: the schema's uuid v7 is generated
-- in the application and a raw-SQL insert gets none.
INSERT INTO "topics" ("id", "name", "slug", "display_name", "type", "source", "aliases", "is_active", "translations")
SELECT gen_random_uuid()::text, v."name", v."name", v."display_name", 'category', 'seed', '{}'::text[], true, v."translations"::jsonb
FROM (VALUES
  ('animals', 'Animals', '{"es": {"displayName": "Animales"}}'),
  ('art', 'Art', '{"es": {"displayName": "Arte"}}'),
  ('books', 'Books', '{"es": {"displayName": "Libros"}}'),
  ('comedy', 'Comedy', '{"es": {"displayName": "Comedia"}}'),
  ('comics', 'Comics', '{"es": {"displayName": "Cómics"}}'),
  ('culture', 'Culture', '{"es": {"displayName": "Cultura"}}'),
  ('dev', 'Development', '{"es": {"displayName": "Desarrollo"}}'),
  ('education', 'Education', '{"es": {"displayName": "Educación"}}'),
  ('finance', 'Finance', '{"es": {"displayName": "Finanzas"}}'),
  ('food', 'Food', '{"es": {"displayName": "Comida"}}'),
  ('gaming', 'Gaming', '{"es": {"displayName": "Videojuegos"}}'),
  ('journalism', 'Journalism', '{"es": {"displayName": "Periodismo"}}'),
  ('movies', 'Movies', '{"es": {"displayName": "Películas"}}'),
  ('music', 'Music', '{"es": {"displayName": "Música"}}'),
  ('nature', 'Nature', '{"es": {"displayName": "Naturaleza"}}'),
  ('news', 'News', '{"es": {"displayName": "Noticias"}}'),
  ('pets', 'Pets', '{"es": {"displayName": "Mascotas"}}'),
  ('photography', 'Photography', '{"es": {"displayName": "Fotografía"}}'),
  ('politics', 'Politics', '{"es": {"displayName": "Política"}}'),
  ('science', 'Science', '{"es": {"displayName": "Ciencia"}}'),
  ('sports', 'Sports', '{"es": {"displayName": "Deportes"}}'),
  ('tech', 'Tech', '{"es": {"displayName": "Tecnología"}}'),
  ('tv', 'TV', '{"es": {"displayName": "Televisión"}}'),
  ('writers', 'Writers', '{"es": {"displayName": "Escritores"}}')
) AS v("name", "display_name", "translations")
ON CONFLICT ("name") DO UPDATE SET
  "type" = 'category',
  "is_active" = true,
  "translations" = EXCLUDED."translations" || coalesce("topics"."translations", '{}'::jsonb),
  "updated_at" = now();
