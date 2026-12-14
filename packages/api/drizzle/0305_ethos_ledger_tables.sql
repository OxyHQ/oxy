-- oxy:deploy-phase=pre
-- Reputation is now Ethos (Ethos by Oxy): rename the ledger's five tables, with
-- their constraints and indexes, and leave a view under each former name.
--
-- PRE: the image still serving during the rollout reads and writes the former
-- names. Each view is a plain `SELECT *` over one table, so Postgres makes it
-- updatable: its inserts (with defaults), `ON CONFLICT`, updates, deletes and
-- row locks act on the renamed table. Rolling the image back keeps working the
-- same way. No row is rewritten. The views are dropped by the contract
-- migration once no image uses them.
--
-- `reputation_transactions_source_action_key` keeps its name here: the former
-- image recognises a duplicate award by it.
--
-- ## LOCKS
--
-- ACCESS EXCLUSIVE on the renamed tables and on the three that reference the
-- ledger, for catalogue work only. None is a hot table.
ALTER TABLE "reputation_balances" RENAME TO "ethos_balances";--> statement-breakpoint
ALTER TABLE "reputation_transactions" RENAME TO "ethos_transactions";--> statement-breakpoint
ALTER TABLE "reputation_reviewing_reliability" RENAME TO "ethos_reviewing_reliability";--> statement-breakpoint
ALTER TABLE "reporter_reputation_profiles" RENAME TO "reporter_ethos_profiles";--> statement-breakpoint
ALTER TABLE "reviewer_reputation_profiles" RENAME TO "reviewer_ethos_profiles";--> statement-breakpoint
ALTER TABLE "conduct_strikes" RENAME CONSTRAINT "conduct_strikes_transaction_id_reputation_transactions_id_fk" TO "conduct_strikes_transaction_id_ethos_transactions_id_fk";--> statement-breakpoint
ALTER TABLE "moderation_effects" RENAME CONSTRAINT "moderation_effects_reversal_transaction_id_reputation_transacti" TO "moderation_effects_reversal_transaction_id_ethos_transactions_i";--> statement-breakpoint
ALTER TABLE "moderation_effects" RENAME CONSTRAINT "moderation_effects_transaction_id_reputation_transactions_id_fk" TO "moderation_effects_transaction_id_ethos_transactions_id_fk";--> statement-breakpoint
ALTER TABLE "reporter_ethos_profiles" RENAME CONSTRAINT "reporter_reputation_profiles_confidence_check" TO "reporter_ethos_profiles_confidence_check";--> statement-breakpoint
ALTER TABLE "reporter_ethos_profiles" RENAME CONSTRAINT "reporter_reputation_profiles_confirmed_by_family_object_check" TO "reporter_ethos_profiles_confirmed_by_family_object_check";--> statement-breakpoint
ALTER TABLE "reporter_ethos_profiles" RENAME CONSTRAINT "reporter_reputation_profiles_counts_check" TO "reporter_ethos_profiles_counts_check";--> statement-breakpoint
ALTER TABLE "reporter_ethos_profiles" RENAME CONSTRAINT "reporter_reputation_profiles_pkey" TO "reporter_ethos_profiles_pkey";--> statement-breakpoint
ALTER TABLE "reporter_ethos_profiles" RENAME CONSTRAINT "reporter_reputation_profiles_rejected_by_family_object_check" TO "reporter_ethos_profiles_rejected_by_family_object_check";--> statement-breakpoint
ALTER TABLE "reporter_ethos_profiles" RENAME CONSTRAINT "reporter_reputation_profiles_reliability_check" TO "reporter_ethos_profiles_reliability_check";--> statement-breakpoint
ALTER TABLE "reporter_ethos_profiles" RENAME CONSTRAINT "reporter_reputation_profiles_user_id_key" TO "reporter_ethos_profiles_user_id_key";--> statement-breakpoint
ALTER TABLE "reporter_ethos_profiles" RENAME CONSTRAINT "reporter_reputation_profiles_user_id_users_id_fk" TO "reporter_ethos_profiles_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_conduct_check" TO "ethos_balances_conduct_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_conduct_standing_check" TO "ethos_balances_conduct_standing_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_contribution_points_check" TO "ethos_balances_contribution_points_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_contribution_tier_check" TO "ethos_balances_contribution_tier_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_last_transaction_id_reputation_transactions" TO "ethos_balances_last_transaction_id_ethos_transactions_id_fk";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_negative_check" TO "ethos_balances_negative_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_penalties_check" TO "ethos_balances_penalties_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_personhood_status_check" TO "ethos_balances_personhood_status_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_pkey" TO "ethos_balances_pkey";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_positive_check" TO "ethos_balances_positive_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_reliability_counts_check" TO "ethos_balances_reliability_counts_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_reporting_counts_check" TO "ethos_balances_reporting_counts_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_scores_check" TO "ethos_balances_scores_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_trust_tier_check" TO "ethos_balances_trust_tier_check";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_userId_unique" TO "ethos_balances_userId_unique";--> statement-breakpoint
ALTER TABLE "ethos_balances" RENAME CONSTRAINT "reputation_balances_user_id_users_id_fk" TO "ethos_balances_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "ethos_reviewing_reliability" RENAME CONSTRAINT "reputation_reviewing_reliability_balance_id_reputation_balances" TO "ethos_reviewing_reliability_balance_id_ethos_balances_id_fk";--> statement-breakpoint
ALTER TABLE "ethos_reviewing_reliability" RENAME CONSTRAINT "reputation_reviewing_reliability_key_check" TO "ethos_reviewing_reliability_key_check";--> statement-breakpoint
ALTER TABLE "ethos_reviewing_reliability" RENAME CONSTRAINT "reputation_reviewing_reliability_pkey" TO "ethos_reviewing_reliability_pkey";--> statement-breakpoint
ALTER TABLE "ethos_reviewing_reliability" RENAME CONSTRAINT "reputation_reviewing_reliability_scope_check" TO "ethos_reviewing_reliability_scope_check";--> statement-breakpoint
ALTER TABLE "ethos_reviewing_reliability" RENAME CONSTRAINT "reputation_reviewing_reliability_value_check" TO "ethos_reviewing_reliability_value_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_application_id_applications_id_fk" TO "ethos_transactions_application_id_applications_id_fk";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_category_check" TO "ethos_transactions_category_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_created_by_user_id_users_id_fk" TO "ethos_transactions_created_by_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_credential_id_application_credentials_i" TO "ethos_transactions_credential_id_application_credentials_id_fk";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_depth_check" TO "ethos_transactions_depth_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_pkey" TO "ethos_transactions_pkey";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_reversal_not_self_check" TO "ethos_transactions_reversal_not_self_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_reversed_transaction_id_reputation_tran" TO "ethos_transactions_reversed_transaction_id_ethos_transactions_i";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_reviewed_by_user_id_users_id_fk" TO "ethos_transactions_reviewed_by_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_status_check" TO "ethos_transactions_status_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_target_entity_type_check" TO "ethos_transactions_target_entity_type_check";--> statement-breakpoint
ALTER TABLE "ethos_transactions" RENAME CONSTRAINT "reputation_transactions_user_id_users_id_fk" TO "ethos_transactions_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "reviewer_ethos_profiles" RENAME CONSTRAINT "reviewer_reputation_profiles_category_reliability_object_check" TO "reviewer_ethos_profiles_category_reliability_object_check";--> statement-breakpoint
ALTER TABLE "reviewer_ethos_profiles" RENAME CONSTRAINT "reviewer_reputation_profiles_counts_check" TO "reviewer_ethos_profiles_counts_check";--> statement-breakpoint
ALTER TABLE "reviewer_ethos_profiles" RENAME CONSTRAINT "reviewer_reputation_profiles_global_reliability_check" TO "reviewer_ethos_profiles_global_reliability_check";--> statement-breakpoint
ALTER TABLE "reviewer_ethos_profiles" RENAME CONSTRAINT "reviewer_reputation_profiles_language_reliability_object_check" TO "reviewer_ethos_profiles_language_reliability_object_check";--> statement-breakpoint
ALTER TABLE "reviewer_ethos_profiles" RENAME CONSTRAINT "reviewer_reputation_profiles_pkey" TO "reviewer_ethos_profiles_pkey";--> statement-breakpoint
ALTER TABLE "reviewer_ethos_profiles" RENAME CONSTRAINT "reviewer_reputation_profiles_status_check" TO "reviewer_ethos_profiles_status_check";--> statement-breakpoint
ALTER TABLE "reviewer_ethos_profiles" RENAME CONSTRAINT "reviewer_reputation_profiles_user_id_key" TO "reviewer_ethos_profiles_user_id_key";--> statement-breakpoint
ALTER TABLE "reviewer_ethos_profiles" RENAME CONSTRAINT "reviewer_reputation_profiles_user_id_users_id_fk" TO "reviewer_ethos_profiles_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "validation_requests" RENAME CONSTRAINT "validation_requests_resolved_txn_id_reputation_transactions_id_" TO "validation_requests_resolved_txn_id_ethos_transactions_id_fk";--> statement-breakpoint
ALTER INDEX "reputation_balances_conduct_standing_idx" RENAME TO "ethos_balances_conduct_standing_idx";--> statement-breakpoint
ALTER INDEX "reputation_balances_total_idx" RENAME TO "ethos_balances_total_idx";--> statement-breakpoint
ALTER INDEX "reputation_balances_trust_tier_idx" RENAME TO "ethos_balances_trust_tier_idx";--> statement-breakpoint
ALTER INDEX "reputation_transactions_application_id_idx" RENAME TO "ethos_transactions_application_id_idx";--> statement-breakpoint
ALTER INDEX "reputation_transactions_caused_by_user_key" RENAME TO "ethos_transactions_caused_by_user_key";--> statement-breakpoint
ALTER INDEX "reputation_transactions_user_id_created_at_idx" RENAME TO "ethos_transactions_user_id_created_at_idx";--> statement-breakpoint
ALTER INDEX "reputation_transactions_user_id_status_idx" RENAME TO "ethos_transactions_user_id_status_idx";--> statement-breakpoint
ALTER INDEX "reviewer_reputation_profiles_status_idx" RENAME TO "reviewer_ethos_profiles_status_idx";--> statement-breakpoint
CREATE VIEW "reputation_balances" AS SELECT * FROM "ethos_balances";--> statement-breakpoint
CREATE VIEW "reputation_transactions" AS SELECT * FROM "ethos_transactions";--> statement-breakpoint
CREATE VIEW "reputation_reviewing_reliability" AS SELECT * FROM "ethos_reviewing_reliability";--> statement-breakpoint
CREATE VIEW "reporter_reputation_profiles" AS SELECT * FROM "reporter_ethos_profiles";--> statement-breakpoint
CREATE VIEW "reviewer_reputation_profiles" AS SELECT * FROM "reviewer_ethos_profiles";
