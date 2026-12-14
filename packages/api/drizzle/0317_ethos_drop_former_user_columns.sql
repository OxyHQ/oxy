-- oxy:deploy-phase=post
-- Contract: `users.reputation_tier` and `users.reputation_rank_weight`, their
-- indexes and check, and the trigger that mirrored them with the Ethos columns.
--
-- POST: the image serving before this release already reads and writes only the
-- Ethos columns; nothing names the former ones. The CrowdSource cutover reads
-- `users` by `id` and `verified` alone.
--
-- ## LOCKS
--
-- ACCESS EXCLUSIVE on users for catalogue work only. Nothing slow shares it.
DROP TRIGGER "users_ethos_mirror" ON "users";--> statement-breakpoint
DROP FUNCTION users_ethos_mirror();--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "reputation_rank_weight";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "reputation_tier";
