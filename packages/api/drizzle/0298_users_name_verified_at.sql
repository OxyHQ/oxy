-- oxy:deploy-phase=pre
-- `users.name_verified_at` (OxyHQ/oxy#2602): when the account's first and last name
-- were verified; once set, the name is locked against edits until re-verification.
--
-- `pre`: a nullable column with no default is a catalogue-only ADD COLUMN (no table
-- rewrite), correct for the image still serving, which neither reads nor writes it.
-- `users` is hot, so this ALTER is alone in its file: it takes ACCESS EXCLUSIVE for an
-- instant under the migrator's lock_timeout and retries with backoff.
ALTER TABLE "users" ADD COLUMN "name_verified_at" timestamp with time zone;