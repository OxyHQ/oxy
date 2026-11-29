-- oxy:deploy-phase=pre
--
-- People search ignores accents, compatibility letter forms and case: both the
-- term and the searched text are compared FOLDED (`src/db/peopleSearchFold.ts`).
-- `facu diaz` finds `Facu Díaz`, and `judit` finds `Ｊｕｄｉｔ`. No row changes.
--
--  * users_people_search_fold_trgm_idx: the trigram GIN over the folded
--    concatenation of the searched columns.
--  * users_fold_*_prefix_idx: the four text_pattern_ops b-trees of the
--    short-term (under three characters) prefix branch, over the folded values,
--    cut to 64 characters so no name can exceed a b-tree entry.
--
-- Built BESIDE the indexes the image still serving uses, under new names. 0267
-- (post) drops those once the new image is live.
--
-- PRE: purely additive. Both images answer their own queries from their own
-- indexes.
--
-- Needs a UTF8 database: `normalize()` raises in any other encoding.
--
-- ## BEFORE MERGING: BUILD OUT OF BAND
--
-- `users` is hot and large. A CREATE INDEX here holds SHARE on it until this
-- migration commits (every write blocks), and a GIN trigram build over it does
-- not fit the migrator's 120 s statement_timeout. So on production run each
-- statement below from a one-shot task, one at a time, outside any transaction
-- (ShareUpdateExclusive: reads and writes continue), on a connection with no
-- statement timeout (`PG_STATEMENT_TIMEOUT_MS=0`) —
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "users_people_search_fold_trgm_idx" ON "users" USING gin ((case when octet_length((coalesce(username, '') || ' ' || coalesce(name_first, '') || ' ' || coalesce(name_last, '') || ' ' || coalesce(name_display, '') || ' ' || coalesce(description, ''))) = char_length((coalesce(username, '') || ' ' || coalesce(name_first, '') || ' ' || coalesce(name_last, '') || ' ' || coalesce(name_display, '') || ' ' || coalesce(description, ''))) then lower((coalesce(username, '') || ' ' || coalesce(name_first, '') || ' ' || coalesce(name_last, '') || ' ' || coalesce(name_display, '') || ' ' || coalesce(description, ''))) else lower(translate(normalize(regexp_replace(normalize((coalesce(username, '') || ' ' || coalesce(name_first, '') || ' ' || coalesce(name_last, '') || ' ' || coalesce(name_display, '') || ' ' || coalesce(description, '')), NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), 'øØłŁđĐħĦŧŦı', 'oollddhhtti')) end) gin_trgm_ops);
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "users_fold_username_prefix_idx" ON "users" USING btree (left(btrim(case when octet_length(username) = char_length(username) then lower(username) else lower(translate(normalize(regexp_replace(normalize(username, NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), 'øØłŁđĐħĦŧŦı', 'oollddhhtti')) end), 64) text_pattern_ops);
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "users_fold_name_first_prefix_idx" ON "users" USING btree (left(btrim(case when octet_length(name_first) = char_length(name_first) then lower(name_first) else lower(translate(normalize(regexp_replace(normalize(name_first, NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), 'øØłŁđĐħĦŧŦı', 'oollddhhtti')) end), 64) text_pattern_ops);
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "users_fold_name_last_prefix_idx" ON "users" USING btree (left(btrim(case when octet_length(name_last) = char_length(name_last) then lower(name_last) else lower(translate(normalize(regexp_replace(normalize(name_last, NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), 'øØłŁđĐħĦŧŦı', 'oollddhhtti')) end), 64) text_pattern_ops);
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "users_fold_name_display_prefix_idx" ON "users" USING btree (left(btrim(case when octet_length(name_display) = char_length(name_display) then lower(name_display) else lower(translate(normalize(regexp_replace(normalize(name_display, NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), 'øØłŁđĐħĦŧŦı', 'oollddhhtti')) end), 64) text_pattern_ops);
--
-- then check that all five are valid —
--
--   SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--    WHERE c.relname IN ('users_people_search_fold_trgm_idx', 'users_fold_username_prefix_idx', 'users_fold_name_first_prefix_idx', 'users_fold_name_last_prefix_idx', 'users_fold_name_display_prefix_idx');  -- five rows, all t
--
-- and collect the expression statistics the planner needs (0266 does it too):
--
--   ANALYZE users;
--
-- This migration then only finds them. Where they do not exist and `users` is
-- small (a fresh or development database) it builds them in place. It REFUSES,
-- before taking any lock that blocks writes, to build them on a large `users`,
-- and it refuses an INVALID index left by a failed CREATE INDEX CONCURRENTLY:
-- DROP INDEX CONCURRENTLY it and build it again.
DO $$
DECLARE
  wanted constant text[] := ARRAY['users_people_search_fold_trgm_idx', 'users_fold_username_prefix_idx', 'users_fold_name_first_prefix_idx', 'users_fold_name_last_prefix_idx', 'users_fold_name_display_prefix_idx'];
  invalid text;
  missing text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO invalid
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema()
    AND c.relname = ANY (wanted)
    AND NOT i.indisvalid;
  IF invalid IS NOT NULL THEN
    RAISE EXCEPTION 'people search index not valid: %. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before migrating.', invalid;
  END IF;

  SELECT string_agg(name, ', ') INTO missing
  FROM unnest(wanted) AS name
  WHERE to_regclass(quote_ident(current_schema()) || '.' || quote_ident(name)) IS NULL;
  -- reltuples is the planner's row estimate (-1 on a never-analysed table).
  IF missing IS NOT NULL AND (
    SELECT c.reltuples FROM pg_class c
    WHERE c.oid = to_regclass(quote_ident(current_schema()) || '.users')
  ) > 100000 THEN
    RAISE EXCEPTION 'people search index missing on a large users table: %. Build it CONCURRENTLY out of band first (see the header of this migration).', missing;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_people_search_fold_trgm_idx" ON "users" USING gin ((case when octet_length((coalesce(username, '') || ' ' || coalesce(name_first, '') || ' ' || coalesce(name_last, '') || ' ' || coalesce(name_display, '') || ' ' || coalesce(description, ''))) = char_length((coalesce(username, '') || ' ' || coalesce(name_first, '') || ' ' || coalesce(name_last, '') || ' ' || coalesce(name_display, '') || ' ' || coalesce(description, ''))) then lower((coalesce(username, '') || ' ' || coalesce(name_first, '') || ' ' || coalesce(name_last, '') || ' ' || coalesce(name_display, '') || ' ' || coalesce(description, ''))) else lower(translate(normalize(regexp_replace(normalize((coalesce(username, '') || ' ' || coalesce(name_first, '') || ' ' || coalesce(name_last, '') || ' ' || coalesce(name_display, '') || ' ' || coalesce(description, '')), NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), 'øØłŁđĐħĦŧŦı', 'oollddhhtti')) end) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_fold_username_prefix_idx" ON "users" USING btree (left(btrim(case when octet_length(username) = char_length(username) then lower(username) else lower(translate(normalize(regexp_replace(normalize(username, NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), 'øØłŁđĐħĦŧŦı', 'oollddhhtti')) end), 64) text_pattern_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_fold_name_first_prefix_idx" ON "users" USING btree (left(btrim(case when octet_length(name_first) = char_length(name_first) then lower(name_first) else lower(translate(normalize(regexp_replace(normalize(name_first, NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), 'øØłŁđĐħĦŧŦı', 'oollddhhtti')) end), 64) text_pattern_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_fold_name_last_prefix_idx" ON "users" USING btree (left(btrim(case when octet_length(name_last) = char_length(name_last) then lower(name_last) else lower(translate(normalize(regexp_replace(normalize(name_last, NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), 'øØłŁđĐħĦŧŦı', 'oollddhhtti')) end), 64) text_pattern_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_fold_name_display_prefix_idx" ON "users" USING btree (left(btrim(case when octet_length(name_display) = char_length(name_display) then lower(name_display) else lower(translate(normalize(regexp_replace(normalize(name_display, NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), 'øØłŁđĐħĦŧŦı', 'oollddhhtti')) end), 64) text_pattern_ops);
