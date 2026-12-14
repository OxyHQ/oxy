-- oxy:deploy-phase=pre
--
-- The indexes of `users.ethos_rank_weight` and `users.ethos_tier` (0306), which
-- the former columns had.
--
-- ## LOCKS
--
-- `users` is hot and large: build OUT OF BAND first, outside any transaction
-- (ShareUpdateExclusive: reads and writes continue) —
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS users_ethos_rank_weight_idx ON users USING btree (ethos_rank_weight);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS users_ethos_tier_idx ON users USING btree (ethos_tier);
--
-- These statements then find them. A failed CONCURRENTLY build leaves an INVALID
-- index under the name; the guards refuse one.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = 'users_ethos_rank_weight_idx' AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'users_ethos_rank_weight_idx is not valid: a CREATE INDEX CONCURRENTLY failed part-way. DROP INDEX CONCURRENTLY it and build it again before migrating.';
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_ethos_rank_weight_idx" ON "users" USING btree ("ethos_rank_weight");--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = 'users_ethos_tier_idx' AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'users_ethos_tier_idx is not valid: a CREATE INDEX CONCURRENTLY failed part-way. DROP INDEX CONCURRENTLY it and build it again before migrating.';
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_ethos_tier_idx" ON "users" USING btree ("ethos_tier");
