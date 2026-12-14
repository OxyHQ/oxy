-- oxy:deploy-phase=pre
-- `ethos_attestation` joins the signed-record types. `reputation_attestation`
-- stays: records already signed with it are immutable.
--
-- A strict superset, added NOT VALID and validated by the next migration.
ALTER TABLE "signed_records" DROP CONSTRAINT "signed_records_type_check";--> statement-breakpoint
ALTER TABLE "signed_records" ADD CONSTRAINT "signed_records_type_check" CHECK ("signed_records"."type" in ('identity', 'profile', 'ethos_attestation', 'reputation_attestation', 'real_life_attestation', 'validation_verdict', 'personhood_vouch', 'credential', 'node', 'app_record')) NOT VALID;
