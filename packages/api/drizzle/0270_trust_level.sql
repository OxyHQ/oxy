-- oxy:deploy-phase=pre
-- The reputation-derived trust level (0-4), mirrored onto users like
-- reputation_tier. Nothing reads it before this ships: the column starts at 0
-- and recalculateBalance fills it; scripts/backfill-trust-level.ts fills the
-- rows whose balance was last written before this column existed.
--
-- The constant default is a metadata-only change; the CHECK is added NOT VALID
-- and validated after, so the table is not scanned under the exclusive lock.
ALTER TABLE "users" ADD COLUMN "trust_level" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_trust_level_check" CHECK ("users"."trust_level" between 0 and 4) NOT VALID;--> statement-breakpoint
ALTER TABLE "users" VALIDATE CONSTRAINT "users_trust_level_check";
