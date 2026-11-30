-- oxy:deploy-phase=pre
--
-- `file_rendition_requests (lane, enqueued_until)`, for the rendition scheduler's
-- lease check per background lane (renditionRequests.ts, claimDueRenditionRequests):
--
--   select file_id from file_rendition_requests
--   where lane = $1 and enqueued_until >= now() limit 1
--
-- The only index leading with `lane` is `(lane, requested_at, file_id)`, so when
-- no lease is live the check walks every row of the lane. On production
-- (PlanetScale, 2026-11-30 11:24-11:29 UTC, pg_stat_statements delta) all 431k
-- rows were in `bulk`, none leased: 3.7 calls a second, 30 ms and ~3.8k buffers
-- a call, 11% of a core of the primary the whole Oxy ecosystem shares, the
-- primary's top statement. With this index the check is a range scan of the
-- live leases. Results are identical.
--
-- PRE, purely additive: both images issue the same query; the old one just gets
-- a cheaper plan.
--
-- ## LOCKS
--
-- `file_rendition_requests` is written by every upload and rendition dispatch. A
-- plain CREATE INDEX holds SHARE for the build (60 MB, a few seconds): reads
-- continue, those writes block. The migrator runs each migration in a
-- transaction, where CONCURRENTLY is impossible, so on production it is built
-- OUT OF BAND first, outside any transaction, and this migration finds the work
-- done —
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS file_rendition_requests_lane_enqueued_until_idx ON file_rendition_requests USING btree (lane, enqueued_until);
--   SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--    WHERE c.relname = 'file_rendition_requests_lane_enqueued_until_idx';  -- one row, t
--
-- A failed CREATE INDEX CONCURRENTLY leaves an INVALID index under the same
-- name, which `IF NOT EXISTS` would silently accept; the guard refuses it.
-- `DROP INDEX CONCURRENTLY` it and build it again before migrating.
CREATE INDEX IF NOT EXISTS "file_rendition_requests_lane_enqueued_until_idx" ON "file_rendition_requests" USING btree ("lane","enqueued_until");--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'file_rendition_requests_lane_enqueued_until_idx'
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'file_rendition_requests_lane_enqueued_until_idx is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before migrating.';
  END IF;
END $$;
