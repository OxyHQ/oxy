-- oxy:deploy-phase=pre
-- Copy the two renamed `users` values into the Ethos columns. Only rows that
-- differ from the column defaults hold anything to copy (14 in production when
-- this was written, of 1.06 million), and both predicates read an index on the
-- former columns. No value changes; scoring is untouched.
--
-- Its own migration: row locks only, after the columns and their mirror commit.
UPDATE "users"
SET "ethos_tier" = "reputation_tier",
    "ethos_rank_weight" = "reputation_rank_weight"
WHERE "reputation_tier" IN ('restricted', 'trusted', 'high_trust', 'verified')
   OR "reputation_rank_weight" < 0.1
   OR "reputation_rank_weight" > 0.1;
