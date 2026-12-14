-- oxy:deploy-phase=pre
-- The people-search account documents read `users.ethos_tier` and
-- `users.ethos_rank_weight`. HAND-WRITTEN: PEOPLE_SEARCH_ETHOS_DDL in
-- src/db/schema/peopleSearchTriggers.ts, which its test holds this file to.
--
-- PRE: the Ethos columns already mirror the former ones (0306, 0308), so every
-- document computes as before under either image. The documents do not change.
CREATE OR REPLACE FUNCTION people_search_account_documents_v2(account_ids text[])
RETURNS SETOF people_search_documents
LANGUAGE sql STABLE AS $$
  SELECT account.id, 2::smallint,
         folded.username, folded.name_first, folded.name_last, folded.name_display,
         concat_ws(E'\n', folded.username, folded.name_first, folded.name_last,
                   folded.name_display, folded.description),
         account.account_status <> 'archived'
           AND account.ethos_tier <> 'restricted'
           AND NOT account.privacy_is_private_account,
         account.type,
         account.kind,
         account.ethos_rank_weight,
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
CREATE OR REPLACE TRIGGER users_people_search_update AFTER UPDATE ON users
FOR EACH ROW WHEN (OLD.username IS DISTINCT FROM NEW.username
  OR OLD.name_first IS DISTINCT FROM NEW.name_first
  OR OLD.name_last IS DISTINCT FROM NEW.name_last
  OR OLD.name_display IS DISTINCT FROM NEW.name_display
  OR OLD.description IS DISTINCT FROM NEW.description
  OR OLD.type IS DISTINCT FROM NEW.type
  OR OLD.kind IS DISTINCT FROM NEW.kind
  OR OLD.account_status IS DISTINCT FROM NEW.account_status
  OR OLD.ethos_tier IS DISTINCT FROM NEW.ethos_tier
  OR OLD.privacy_is_private_account IS DISTINCT FROM NEW.privacy_is_private_account
  OR OLD.ethos_rank_weight IS DISTINCT FROM NEW.ethos_rank_weight)
EXECUTE FUNCTION people_search_accounts_sync_v2();
