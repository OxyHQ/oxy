-- oxy:deploy-phase=pre
--
-- The functions and triggers that keep people_search_documents and
-- people_search_places equal to the accounts and saved places they project.
--
-- HAND-WRITTEN (drizzle-kit generate --custom): drizzle-kit cannot emit a
-- function or a trigger. The authoritative text is PEOPLE_SEARCH_FUNCTION_DDL
-- and PEOPLE_SEARCH_TRIGGER_DDL in src/db/schema/peopleSearchTriggers.ts, which
-- also explains the design; its test fails if this file stops carrying that
-- text verbatim.
--
-- PRE: the image still serving needs no code for this. From here on its writes
-- are projected like every other write; rows that already exist are filled by the
-- backfill. Each insert, and each change of a searched value, now also writes its
-- document, in the same transaction.
--
-- normalize() needs a UTF8 database, and a trigger that raised would fail the
-- write that fired it, so the encoding is checked before anything is installed.
--
-- ## LOCKS
--
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on users and user_locations: reads
-- continue, writes wait until this migration commits. Catalogue changes only, so
-- an instant, under the migrator's lock_timeout.
DO $$
BEGIN
  IF current_setting('server_encoding') <> 'UTF8' THEN
    RAISE EXCEPTION 'people search folding needs a UTF8 database, not %', current_setting('server_encoding');
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION people_search_fold_v1(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN (
  SELECT CASE
    WHEN octet_length(body.value) = char_length(body.value)
      THEN lower(translate(body.value, E'\n', ' '))
    WHEN char_length(body.value) <= 500
      THEN lower(translate(normalize(regexp_replace(normalize(body.value, NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), E'øØłŁđĐħĦŧŦı\n', 'oollddhhtti '))
    ELSE (
      SELECT string_agg(
        lower(translate(normalize(regexp_replace(normalize(substr(body.value, piece.start, 500), NFKD), '[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]', '', 'g'), NFC), E'øØłŁđĐħĦŧŦı\n', 'oollddhhtti ')),
        '' ORDER BY piece.start)
      FROM generate_series(1, char_length(body.value), 500) AS piece(start)
    )
  END
  FROM (SELECT left(value, 10000) AS value) AS body
);
--> statement-breakpoint
CREATE FUNCTION people_search_account_documents_v1(account_ids text[])
RETURNS SETOF people_search_documents
LANGUAGE sql STABLE AS $$
  SELECT account.id, 1::smallint,
         folded.username, folded.name_first, folded.name_last, folded.name_display,
         concat_ws(E'\n', folded.username, folded.name_first, folded.name_last,
                   folded.name_display, folded.description)
  FROM users AS account
  CROSS JOIN LATERAL (
    SELECT nullif(left(btrim(people_search_fold_v1(left(account.username, 640))), 320), '') AS username,
           nullif(left(btrim(people_search_fold_v1(left(account.name_first, 640))), 320), '') AS name_first,
           nullif(left(btrim(people_search_fold_v1(left(account.name_last, 640))), 320), '') AS name_last,
           nullif(left(btrim(people_search_fold_v1(left(account.name_display, 640))), 320), '') AS name_display,
           nullif(left(people_search_fold_v1(account.description), 10000), '') AS description
    -- Keeps the fold from being inlined, and so repeated, at each reference.
    OFFSET 0
  ) AS folded
  WHERE account.id = ANY (account_ids)
$$;
--> statement-breakpoint
CREATE FUNCTION people_search_place_documents_v1(location_ids text[])
RETURNS SETOF people_search_places
LANGUAGE sql STABLE AS $$
  SELECT place.id, place.user_id, 1::smallint,
         concat_ws(E'\n', nullif(left(btrim(people_search_fold_v1(left(place.name, 640))), 320), ''), nullif(left(btrim(people_search_fold_v1(left(place.city, 640))), 320), ''),
                   nullif(left(btrim(people_search_fold_v1(left(place.country, 640))), 320), ''))
  FROM user_locations AS place
  WHERE place.id = ANY (location_ids)
$$;
--> statement-breakpoint
CREATE FUNCTION people_search_accounts_put_v1(account_ids text[]) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  INSERT INTO people_search_documents AS document
  SELECT * FROM people_search_account_documents_v1(account_ids)
  ON CONFLICT (user_id) DO UPDATE SET
    fold_version = excluded.fold_version,
    username = excluded.username,
    name_first = excluded.name_first,
    name_last = excluded.name_last,
    name_display = excluded.name_display,
    search_text = excluded.search_text
  WHERE document IS DISTINCT FROM excluded;
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END $$;
--> statement-breakpoint
CREATE FUNCTION people_search_places_put_v1(location_ids text[]) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  INSERT INTO people_search_places AS document
  SELECT * FROM people_search_place_documents_v1(location_ids)
  ON CONFLICT (location_id) DO UPDATE SET
    user_id = excluded.user_id,
    fold_version = excluded.fold_version,
    search_text = excluded.search_text
  WHERE document IS DISTINCT FROM excluded;
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END $$;
--> statement-breakpoint
CREATE FUNCTION people_search_accounts_fill_v1(source_ids text[]) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  present text[];
  behind text[];
BEGIN
  SELECT coalesce(array_agg(document.user_id), '{}') INTO present
  FROM people_search_documents AS document WHERE document.user_id = ANY (source_ids);
  SELECT array_agg(source.id) INTO behind
  FROM users AS source
  WHERE source.id = ANY (source_ids) AND source.id <> ALL (present);
  -- Only the documents that exist are computed here; a missing one is computed
  -- once, by the put. One statement, one snapshot: a document and its source are
  -- read as they were committed together, so a difference is real.
  SELECT behind || array_agg(document.user_id) INTO behind
  FROM people_search_account_documents_v1(present) AS computed
  JOIN people_search_documents AS document ON document.user_id = computed.user_id
  WHERE document IS DISTINCT FROM computed;
  IF behind IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM 1 FROM users WHERE id = ANY (behind) ORDER BY id FOR NO KEY UPDATE;
  -- A NEW statement: its snapshot is taken now, after the locks were granted.
  RETURN people_search_accounts_put_v1(behind);
END $$;
--> statement-breakpoint
CREATE FUNCTION people_search_places_fill_v1(source_ids text[]) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  present text[];
  behind text[];
BEGIN
  SELECT coalesce(array_agg(document.location_id), '{}') INTO present
  FROM people_search_places AS document WHERE document.location_id = ANY (source_ids);
  SELECT array_agg(source.id) INTO behind
  FROM user_locations AS source
  WHERE source.id = ANY (source_ids) AND source.id <> ALL (present);
  -- Only the documents that exist are computed here; a missing one is computed
  -- once, by the put. One statement, one snapshot: a document and its source are
  -- read as they were committed together, so a difference is real.
  SELECT behind || array_agg(document.location_id) INTO behind
  FROM people_search_place_documents_v1(present) AS computed
  JOIN people_search_places AS document ON document.location_id = computed.location_id
  WHERE document IS DISTINCT FROM computed;
  IF behind IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM 1 FROM user_locations WHERE id = ANY (behind) ORDER BY id FOR NO KEY UPDATE;
  -- A NEW statement: its snapshot is taken now, after the locks were granted.
  RETURN people_search_places_put_v1(behind);
END $$;
--> statement-breakpoint
CREATE FUNCTION people_search_accounts_sync_v1() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM people_search_accounts_put_v1(ARRAY[NEW.id]);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION people_search_places_sync_v1() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM people_search_places_put_v1(ARRAY[NEW.id]);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER users_people_search_insert AFTER INSERT ON users
FOR EACH ROW EXECUTE FUNCTION people_search_accounts_sync_v1();
--> statement-breakpoint
CREATE TRIGGER users_people_search_update AFTER UPDATE ON users
FOR EACH ROW WHEN (OLD.username IS DISTINCT FROM NEW.username
  OR OLD.name_first IS DISTINCT FROM NEW.name_first
  OR OLD.name_last IS DISTINCT FROM NEW.name_last
  OR OLD.name_display IS DISTINCT FROM NEW.name_display
  OR OLD.description IS DISTINCT FROM NEW.description)
EXECUTE FUNCTION people_search_accounts_sync_v1();
--> statement-breakpoint
CREATE TRIGGER user_locations_people_search_insert AFTER INSERT ON user_locations
FOR EACH ROW EXECUTE FUNCTION people_search_places_sync_v1();
--> statement-breakpoint
CREATE TRIGGER user_locations_people_search_update AFTER UPDATE ON user_locations
FOR EACH ROW WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id
  OR OLD.name IS DISTINCT FROM NEW.name
  OR OLD.city IS DISTINCT FROM NEW.city
  OR OLD.country IS DISTINCT FROM NEW.country)
EXECUTE FUNCTION people_search_places_sync_v1();
