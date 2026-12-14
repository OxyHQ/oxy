-- oxy:deploy-phase=pre
-- ADR 0074: every username is lowercase. Lowercases each username that still has a
-- capital and records the original in `username_case_backfills`, in one statement, so the
-- change and its record cannot disagree.
--
-- IDEMPOTENT: it selects only usernames that differ from their lowercase, so a second run
-- finds nothing. Production held eight (measured 2026-12-14), all `local` `personal`
-- accounts.
--
-- NO COLLISION IS POSSIBLE, so none is handled: `users_lower_username_key` is unique on
-- `lower(btrim(username))`, and lowercasing a value does not change that key. Two accounts
-- that differed only by case could never have been stored, and none was
-- (the production read-back of 2026-12-14 found zero).
--
-- PRE: a username that is lowercase already resolves the same under the old image, which
-- matches case-insensitively, and the new one. No ACCESS EXCLUSIVE lock: row locks on the
-- accounts that change, and the `people_search_documents` trigger follows each rename.
WITH target AS (
  SELECT "id", "username" FROM "users" WHERE "username" <> lower("username") FOR UPDATE
), renamed AS (
  UPDATE "users" SET "username" = lower(target."username")
  FROM target
  WHERE "users"."id" = target."id"
  RETURNING "users"."id" AS "user_id", target."username" AS "original_username", "users"."username" AS "username"
)
INSERT INTO "username_case_backfills" ("user_id", "original_username", "username")
SELECT "user_id", "original_username", "username" FROM renamed
ON CONFLICT ("user_id") DO NOTHING;
