-- oxy:deploy-phase=pre
-- oxy:lock-review=file_geo_restrictions holds only an authority's orders (a handful of rows at most, none before the first order); the constant DEFAULT adds the column without a rewrite and the CHECK scans that table in a moment
-- A restriction is a block list (an authority's order) or an allow list (an application limiting its own files to some countries); every existing row is a block list.
ALTER TABLE "file_geo_restrictions" ADD COLUMN "kind" text DEFAULT 'block' NOT NULL;--> statement-breakpoint
ALTER TABLE "file_geo_restrictions" ADD CONSTRAINT "file_geo_restrictions_kind_check" CHECK ("file_geo_restrictions"."kind" in ('block', 'allow'));