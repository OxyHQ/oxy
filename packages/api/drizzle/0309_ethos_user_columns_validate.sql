-- oxy:deploy-phase=pre
-- VALIDATE takes SHARE UPDATE EXCLUSIVE: readers and writers keep going.
ALTER TABLE "users" VALIDATE CONSTRAINT "users_ethos_tier_check";
