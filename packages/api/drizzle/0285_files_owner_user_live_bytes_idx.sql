-- oxy:deploy-phase=pre
--
-- One account's live rows and their sizes, index-only: what
-- `storage_usage_reconcile` (0284) sums. A reconcile runs under the account's
-- usage-row lock, so it must not read the `files` heap at random.
--
-- ## LOCKS
--
-- `files` is hot and large: build OUT OF BAND first, outside any transaction
-- (ShareUpdateExclusive: reads and writes continue) —
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS files_owner_user_id_live_bytes_idx ON files USING btree (owner_user_id, id, size) WHERE owner_user_id IS NOT NULL AND status IN ('active', 'trash', 'blocked');
--
-- This statement then finds it. A failed CONCURRENTLY build leaves an INVALID
-- index under the name; the guard refuses one.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = 'files_owner_user_id_live_bytes_idx' AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'files_owner_user_id_live_bytes_idx is not valid: a CREATE INDEX CONCURRENTLY failed part-way. DROP INDEX CONCURRENTLY it and build it again before migrating.';
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_owner_user_id_live_bytes_idx" ON "files" USING btree ("owner_user_id","id","size") WHERE "files"."owner_user_id" is not null and "files"."status" in ('active', 'trash', 'blocked');
