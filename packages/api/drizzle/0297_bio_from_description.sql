-- oxy:deploy-phase=pre
-- One bio (OxyHQ/oxy#2602): copy `description` into `bio` where the account has no
-- bio. Until now two columns held the same text and readers disagreed about which
-- one counts (`bio ?? description` in the actor, `bio || description` in Mention's
-- SSR, `bio` alone in Mention's actor); from here `bio` is canonical and every
-- reader resolves it through `profileResolution.service.ts`.
--
-- `pre`: it only fills a NULL/blank `bio` and never touches `description`, so the
-- image still serving (which reads either column) is unaffected, and rolling back
-- loses nothing. For one release every profile write sets BOTH columns, so
-- `description` stays a faithful mirror and the later removal of its reads is safe.
--
-- A single UPDATE of only the rows that need it. `users` is hot, but this takes
-- row locks on those rows only (no ALTER, no ACCESS EXCLUSIVE), fires no trigger
-- (the people-search and identity-signal triggers watch other columns) and leaves
-- `updated_at` as it was: this is a data copy, not an edit by the account holder.
-- Re-running it is a no-op.
--
-- oxy:lock-review=row-level UPDATE on a hot table, no ALTER and no trigger fires; only rows with a description and no bio are touched
UPDATE "users"
SET "bio" = "description"
WHERE ("bio" IS NULL OR "bio" !~ '\S')
  AND "description" ~ '\S';
