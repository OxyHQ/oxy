-- oxy:deploy-phase=pre
-- The duplicate-award guard takes its Ethos name. PRE is safe: the image serving
-- during this rollout recognises the index under either name. Catalogue only.
ALTER INDEX "reputation_transactions_source_action_key" RENAME TO "ethos_transactions_source_action_key";
