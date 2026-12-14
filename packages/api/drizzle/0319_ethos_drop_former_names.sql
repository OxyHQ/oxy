-- oxy:deploy-phase=post
-- Contract: the last database objects under the feature's former name. The five
-- `reputation_*` views (0305), and
-- `application_moderation_trust.global_reputation_effects_allowed` with the
-- trigger that mirrored it (0307).
--
-- POST: no oxy image has read them since 0305/0307 shipped. The one outside
-- reader, the CrowdSource cutover export, reads the `ethos_*` names since
-- OxyHQ/CrowdSource#408 (its login's grants followed the renamed tables).
--
-- What keeps the former spelling, on purpose: data and aliases, not names. Signed
-- records of type `reputation_attestation` are immutable, and `reputation:*`
-- scopes stay accepted.
--
-- ## LOCKS
--
-- ACCESS EXCLUSIVE on the views and on application_moderation_trust, for
-- catalogue work only. Neither is a hot table.
DROP VIEW "reputation_balances";--> statement-breakpoint
DROP VIEW "reputation_transactions";--> statement-breakpoint
DROP VIEW "reputation_reviewing_reliability";--> statement-breakpoint
DROP VIEW "reporter_reputation_profiles";--> statement-breakpoint
DROP VIEW "reviewer_reputation_profiles";--> statement-breakpoint
DROP TRIGGER "application_moderation_trust_ethos_mirror" ON "application_moderation_trust";--> statement-breakpoint
DROP FUNCTION application_moderation_trust_ethos_mirror();--> statement-breakpoint
ALTER TABLE "application_moderation_trust" DROP COLUMN "global_reputation_effects_allowed";
