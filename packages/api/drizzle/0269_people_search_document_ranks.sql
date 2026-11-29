-- oxy:deploy-phase=pre
--
-- Account documents (0267) also carry what a people search tests and orders by:
-- whether the account is listed, whether it is an organization or federated, its
-- reputation rank weight and the length of its username. A search then reads one
-- table. Version 2 of the account document: the fold and the saved places do not
-- change.
--
-- The column additions are generated; the rest is HAND-WRITTEN and is
-- PEOPLE_SEARCH_RANKS_LOCK_DDL and PEOPLE_SEARCH_RANKS_DDL in
-- src/db/schema/peopleSearchTriggers.ts, which its test holds this file to.
--
-- PRE: no search reads the documents yet. The rows written since 0268 keep their
-- text and are not listed until rewritten; the backfill of version 2 rewrites
-- them with the rest, under a new state row, so nothing is read as ready before
-- every row is version 2. Merge it BEFORE the first backfill runs, or the whole
-- table is filled twice. The image serving during the rollout calls the dropped
-- version 1 fill only from its backfill, which then rests and writes nothing.
--
-- Rolling the image back leaves search as it is today; its backfill cannot fill
-- (the functions it calls are gone) and rests.
--
-- ## LOCKS
--
-- SHARE ROW EXCLUSIVE on users first (reads continue, writes wait until this
-- migration commits), so that no writer can hold the row lock its trigger needs
-- while waiting. Then ACCESS EXCLUSIVE on people_search_documents, which nothing
-- reads. Adding columns with constant defaults rewrites nothing, and the rest is
-- catalogue work: an instant, under the migrator's lock_timeout.
LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
ALTER TABLE people_search_documents SET (fillfactor = 90);--> statement-breakpoint
ALTER TABLE "people_search_documents" ADD COLUMN "listable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "people_search_documents" ADD COLUMN "organization" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "people_search_documents" ADD COLUMN "federated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "people_search_documents" ADD COLUMN "rank_weight" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "people_search_documents" ADD COLUMN "username_length" integer;--> statement-breakpoint
CREATE FUNCTION people_search_account_documents_v2(account_ids text[])
RETURNS SETOF people_search_documents
LANGUAGE sql STABLE AS $$
  SELECT account.id, 2::smallint,
         folded.username, folded.name_first, folded.name_last, folded.name_display,
         concat_ws(E'\n', folded.username, folded.name_first, folded.name_last,
                   folded.name_display, folded.description),
         account.account_status <> 'archived'
           AND account.reputation_tier <> 'restricted'
           AND NOT account.privacy_is_private_account,
         account.kind = 'organization',
         account.type = 'federated',
         account.reputation_rank_weight,
         char_length(btrim(account.username))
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
$$;--> statement-breakpoint
CREATE FUNCTION people_search_accounts_put_v2(account_ids text[]) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  written integer;
BEGIN
  INSERT INTO people_search_documents AS document
  SELECT * FROM people_search_account_documents_v2(account_ids)
  ON CONFLICT (user_id) DO UPDATE SET
    fold_version = excluded.fold_version,
    username = excluded.username,
    name_first = excluded.name_first,
    name_last = excluded.name_last,
    name_display = excluded.name_display,
    search_text = excluded.search_text,
    listable = excluded.listable,
    organization = excluded.organization,
    federated = excluded.federated,
    rank_weight = excluded.rank_weight,
    username_length = excluded.username_length
  WHERE document IS DISTINCT FROM excluded;
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END $$;--> statement-breakpoint
CREATE FUNCTION people_search_accounts_fill_v2(source_ids text[]) RETURNS integer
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
  FROM people_search_account_documents_v2(present) AS computed
  JOIN people_search_documents AS document ON document.user_id = computed.user_id
  WHERE document IS DISTINCT FROM computed;
  IF behind IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM 1 FROM users WHERE id = ANY (behind) ORDER BY id FOR NO KEY UPDATE;
  -- A NEW statement: its snapshot is taken now, after the locks were granted.
  RETURN people_search_accounts_put_v2(behind);
END $$;--> statement-breakpoint
CREATE FUNCTION people_search_accounts_sync_v2() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM people_search_accounts_put_v2(ARRAY[NEW.id]);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER users_people_search_insert AFTER INSERT ON users
FOR EACH ROW EXECUTE FUNCTION people_search_accounts_sync_v2();--> statement-breakpoint
CREATE OR REPLACE TRIGGER users_people_search_update AFTER UPDATE ON users
FOR EACH ROW WHEN (OLD.username IS DISTINCT FROM NEW.username
  OR OLD.name_first IS DISTINCT FROM NEW.name_first
  OR OLD.name_last IS DISTINCT FROM NEW.name_last
  OR OLD.name_display IS DISTINCT FROM NEW.name_display
  OR OLD.description IS DISTINCT FROM NEW.description
  OR OLD.type IS DISTINCT FROM NEW.type
  OR OLD.kind IS DISTINCT FROM NEW.kind
  OR OLD.account_status IS DISTINCT FROM NEW.account_status
  OR OLD.reputation_tier IS DISTINCT FROM NEW.reputation_tier
  OR OLD.privacy_is_private_account IS DISTINCT FROM NEW.privacy_is_private_account
  OR OLD.reputation_rank_weight IS DISTINCT FROM NEW.reputation_rank_weight)
EXECUTE FUNCTION people_search_accounts_sync_v2();--> statement-breakpoint
DROP FUNCTION people_search_accounts_sync_v1();--> statement-breakpoint
DROP FUNCTION people_search_accounts_fill_v1(text[]);--> statement-breakpoint
DROP FUNCTION people_search_accounts_put_v1(text[]);--> statement-breakpoint
DROP FUNCTION people_search_account_documents_v1(text[]);
