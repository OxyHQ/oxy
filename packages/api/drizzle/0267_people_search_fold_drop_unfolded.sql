-- oxy:deploy-phase=post
--
-- Drops the unfolded people-search indexes once the image filtering on 0265's
-- folded expressions is the only one serving.
--
-- ## LOCKS
--
-- Catalogue changes: each DROP INDEX holds ACCESS EXCLUSIVE on `users` until
-- this migration commits, an instant, under the migrator's lock_timeout. To
-- avoid even that, run these out of band AFTER the new image is live (never
-- before: the old image's searches need them); the DROPs below then no-op —
--
--   DROP INDEX CONCURRENTLY IF EXISTS users_people_search_trgm_idx;
--   DROP INDEX CONCURRENTLY IF EXISTS users_lower_username_prefix_idx;
--   DROP INDEX CONCURRENTLY IF EXISTS users_lower_name_first_prefix_idx;
--   DROP INDEX CONCURRENTLY IF EXISTS users_lower_name_last_prefix_idx;
--   DROP INDEX CONCURRENTLY IF EXISTS users_lower_name_display_prefix_idx;
--
-- ## ROLLBACK
--
-- Once these are gone, an image older than 0265's still answers people search,
-- but from a sequential scan of `users`. Before rolling back past it, rebuild
-- them, outside any transaction —
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS users_people_search_trgm_idx ON users USING gin ((coalesce(username, '') || ' ' || coalesce(name_first, '') || ' ' || coalesce(name_last, '') || ' ' || coalesce(name_display, '') || ' ' || coalesce(description, '')) gin_trgm_ops);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS users_lower_username_prefix_idx ON users USING btree (lower(btrim(username)) text_pattern_ops);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS users_lower_name_first_prefix_idx ON users USING btree (lower(name_first) text_pattern_ops);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS users_lower_name_last_prefix_idx ON users USING btree (lower(name_last) text_pattern_ops);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS users_lower_name_display_prefix_idx ON users USING btree (lower(name_display) text_pattern_ops);
DROP INDEX IF EXISTS "users_people_search_trgm_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "users_lower_username_prefix_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "users_lower_name_first_prefix_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "users_lower_name_last_prefix_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "users_lower_name_display_prefix_idx";
