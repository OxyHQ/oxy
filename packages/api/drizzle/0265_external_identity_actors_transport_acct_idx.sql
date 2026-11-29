-- oxy:deploy-phase=pre
--
-- `external_identity_actors (transport_acct)`: the acct an actor was reached
-- through. It is looked up by the registry (externalIdentityRegistry.service.ts),
-- the cache inspection and the federation routes, and there was no index on it,
-- so each lookup was a scan of the whole table (~1M rows, 149 MB). On production
-- (PlanetScale, 2026-11-29), `actor_uri = $1 or transport_acct = $2` joined to
-- external_identities took EXPLAIN (ANALYZE, BUFFERS) 305 ms and 19,100
-- buffers (Seq Scan, 1,013,619 rows removed by filter), 260 ms mean over 50
-- calls in pg_stat_statements. With the index, the `or` becomes a BitmapOr of
-- the primary key and this index.
--
-- PRE, purely additive: both images issue the same queries; the old one just
-- gets a cheaper plan.
--
-- ## LOCKS
--
-- `external_identity_actors` is written by every federated actor registration.
-- A plain CREATE INDEX holds SHARE for the build: reads continue, those writes
-- block. The migrator runs each migration in a transaction, where CONCURRENTLY
-- is impossible, so on production build it OUT OF BAND first, from a one-shot
-- task, outside any transaction (as 0264), and let this migration find the
-- work done —
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS external_identity_actors_transport_acct_idx ON external_identity_actors USING btree (transport_acct);
--   SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--    WHERE c.relname = 'external_identity_actors_transport_acct_idx';  -- one row, t
--
-- A failed CREATE INDEX CONCURRENTLY leaves an INVALID index under the same
-- name, which `IF NOT EXISTS` would silently accept; the guard refuses it.
-- `DROP INDEX CONCURRENTLY` it and build it again before migrating.
CREATE INDEX IF NOT EXISTS "external_identity_actors_transport_acct_idx" ON "external_identity_actors" USING btree ("transport_acct");--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'external_identity_actors_transport_acct_idx'
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'external_identity_actors_transport_acct_idx is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before migrating.';
  END IF;
END $$;
