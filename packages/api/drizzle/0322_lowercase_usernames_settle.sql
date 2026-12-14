-- oxy:deploy-phase=post
-- ADR 0074: the same statement as 0321, run again once the new image has rolled out.
--
-- The image that was serving while 0321 ran still accepted a username with a capital, so
-- an account could have been created in between. This catches it, so the constraint that
-- follows (0323) validates over a table with none. Idempotent: when 0321 left nothing, it
-- changes nothing.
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
