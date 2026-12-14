-- oxy:deploy-phase=pre
-- oxy:lock-review=the new foreign keys on content_claim_targets name columns added in this same migration, NULL on every existing row, and the table holds one row per URL of a legal claim (hundreds, not millions)
-- DMCA automation (docs/moderation/legal-flows-design.md §3): proof of suit, the statutory clock on a
-- counter-notice, page targets in an application, copyright strikes and upload suspensions, and the
-- jury cases Oxy opens. The content-claim tables are small; their CHECKs are rebuilt in place.
CREATE TABLE "content_claim_suit_notices" (
	"id" text PRIMARY KEY NOT NULL,
	"claim_id" text NOT NULL,
	"counter_notice_id" text NOT NULL,
	"court_ciphertext" text NOT NULL,
	"case_number_ciphertext" text NOT NULL,
	"filed_on" text NOT NULL,
	"signature_ciphertext" text NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "content_claim_suit_notices_filed_on_check" CHECK ("content_claim_suit_notices"."filed_on" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
);
--> statement-breakpoint
CREATE TABLE "account_limitations" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"statement_id" text,
	"strike_ids" text[] NOT NULL,
	"lifted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "account_limitations_kind_check" CHECK ("account_limitations"."kind" in ('upload_suspension')),
	CONSTRAINT "account_limitations_period_check" CHECK ("account_limitations"."ends_at" > "account_limitations"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "copyright_strikes" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"claim_id" text NOT NULL,
	"counter_notice_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"decide_after" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"reversed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "copyright_strikes_status_check" CHECK ("copyright_strikes"."status" in ('pending', 'confirmed', 'reversed') and ("copyright_strikes"."status" = 'confirmed') = ("copyright_strikes"."confirmed_at" is not null) and ("copyright_strikes"."status" = 'reversed') = ("copyright_strikes"."reversed_at" is not null) and ("copyright_strikes"."status" = 'pending') = ("copyright_strikes"."reason" is null)),
	CONSTRAINT "copyright_strikes_reason_check" CHECK ("copyright_strikes"."reason" is null or "copyright_strikes"."reason" in ('uncontested', 'suit_filed', 'jury_violation', 'jury_no_violation', 'jury_timeout'))
);
--> statement-breakpoint
CREATE TABLE "moderation_jury_cases" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"subject_user_id" text NOT NULL,
	"claim_id" text,
	"counter_notice_id" text,
	"statement_id" text,
	"appeal_ciphertext" text,
	"status" text DEFAULT 'sending' NOT NULL,
	"remote_case_id" text,
	"outcome" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sync_after" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "moderation_jury_cases_kind_check" CHECK ("moderation_jury_cases"."kind" in ('copyright_counter_notice', 'statement_appeal')),
	CONSTRAINT "moderation_jury_cases_status_check" CHECK ("moderation_jury_cases"."status" in ('sending', 'in_review', 'decided', 'failed') and ("moderation_jury_cases"."status" = 'decided') = ("moderation_jury_cases"."outcome" is not null) and ("moderation_jury_cases"."status" in ('sending', 'failed') or "moderation_jury_cases"."remote_case_id" is not null)),
	CONSTRAINT "moderation_jury_cases_subject_check" CHECK (("moderation_jury_cases"."kind" = 'copyright_counter_notice') = ("moderation_jury_cases"."counter_notice_id" is not null) and ("moderation_jury_cases"."kind" = 'statement_appeal') = ("moderation_jury_cases"."statement_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "content_claim_counter_notices" DROP CONSTRAINT "content_claim_counter_notices_file_ids_check";--> statement-breakpoint
ALTER TABLE "content_claim_events" DROP CONSTRAINT "content_claim_events_action_check";--> statement-breakpoint
ALTER TABLE "content_claim_targets" DROP CONSTRAINT "content_claim_targets_resolution_check";--> statement-breakpoint
ALTER TABLE "moderation_mail_outbox" DROP CONSTRAINT "moderation_mail_outbox_purpose_check";--> statement-breakpoint
ALTER TABLE "content_claim_counter_notices" ADD COLUMN "target_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "content_claim_counter_notices" ADD COLUMN "reinstate_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "content_claim_counter_notices" ADD COLUMN "reinstate_by" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "content_claim_counter_notices" ADD COLUMN "resolution" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "content_claim_counter_notices" ADD COLUMN "resolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "content_claim_targets" ADD COLUMN "application_id" text;--> statement-breakpoint
ALTER TABLE "content_claim_targets" ADD COLUMN "entity_type" text;--> statement-breakpoint
ALTER TABLE "content_claim_targets" ADD COLUMN "entity_id" text;--> statement-breakpoint
ALTER TABLE "content_claim_targets" ADD COLUMN "author_user_id" text;--> statement-breakpoint
ALTER TABLE "content_claim_targets" ADD COLUMN "directive_id" text;--> statement-breakpoint
ALTER TABLE "content_claims" ADD COLUMN "automated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "content_claim_suit_notices" ADD CONSTRAINT "content_claim_suit_notices_claim_id_content_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."content_claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_claim_suit_notices" ADD CONSTRAINT "content_claim_suit_notices_counter_notice_id_content_claim_counter_notices_id_fk" FOREIGN KEY ("counter_notice_id") REFERENCES "public"."content_claim_counter_notices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_limitations" ADD CONSTRAINT "account_limitations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_limitations" ADD CONSTRAINT "account_limitations_statement_id_statements_of_reasons_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."statements_of_reasons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "copyright_strikes" ADD CONSTRAINT "copyright_strikes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "copyright_strikes" ADD CONSTRAINT "copyright_strikes_claim_id_content_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."content_claims"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "copyright_strikes" ADD CONSTRAINT "copyright_strikes_counter_notice_id_content_claim_counter_notices_id_fk" FOREIGN KEY ("counter_notice_id") REFERENCES "public"."content_claim_counter_notices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_jury_cases" ADD CONSTRAINT "moderation_jury_cases_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_jury_cases" ADD CONSTRAINT "moderation_jury_cases_claim_id_content_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."content_claims"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_jury_cases" ADD CONSTRAINT "moderation_jury_cases_counter_notice_id_content_claim_counter_notices_id_fk" FOREIGN KEY ("counter_notice_id") REFERENCES "public"."content_claim_counter_notices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_jury_cases" ADD CONSTRAINT "moderation_jury_cases_statement_id_statements_of_reasons_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."statements_of_reasons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "content_claim_suit_notices_counter_notice_key" ON "content_claim_suit_notices" USING btree ("counter_notice_id");--> statement-breakpoint
CREATE INDEX "content_claim_suit_notices_claim_id_idx" ON "content_claim_suit_notices" USING btree ("claim_id");--> statement-breakpoint
CREATE INDEX "content_claim_suit_notices_expires_at_idx" ON "content_claim_suit_notices" USING btree ("expires_at") WHERE "content_claim_suit_notices"."expires_at" is not null;--> statement-breakpoint
CREATE INDEX "account_limitations_user_id_active_idx" ON "account_limitations" USING btree ("user_id","ends_at") WHERE "account_limitations"."lifted_at" is null;--> statement-breakpoint
CREATE INDEX "account_limitations_statement_id_idx" ON "account_limitations" USING btree ("statement_id") WHERE "account_limitations"."statement_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "copyright_strikes_claim_id_user_id_key" ON "copyright_strikes" USING btree ("claim_id","user_id");--> statement-breakpoint
CREATE INDEX "copyright_strikes_user_id_status_idx" ON "copyright_strikes" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "copyright_strikes_decide_after_idx" ON "copyright_strikes" USING btree ("decide_after") WHERE "copyright_strikes"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "copyright_strikes_counter_notice_id_idx" ON "copyright_strikes" USING btree ("counter_notice_id") WHERE "copyright_strikes"."counter_notice_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_jury_cases_counter_notice_key" ON "moderation_jury_cases" USING btree ("counter_notice_id") WHERE "moderation_jury_cases"."counter_notice_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_jury_cases_statement_key" ON "moderation_jury_cases" USING btree ("statement_id") WHERE "moderation_jury_cases"."statement_id" is not null;--> statement-breakpoint
CREATE INDEX "moderation_jury_cases_sync_idx" ON "moderation_jury_cases" USING btree ("sync_after") WHERE "moderation_jury_cases"."sync_after" is not null;--> statement-breakpoint
CREATE INDEX "moderation_jury_cases_subject_user_id_idx" ON "moderation_jury_cases" USING btree ("subject_user_id");--> statement-breakpoint
CREATE INDEX "moderation_jury_cases_claim_id_idx" ON "moderation_jury_cases" USING btree ("claim_id") WHERE "moderation_jury_cases"."claim_id" is not null;--> statement-breakpoint
ALTER TABLE "content_claim_targets" ADD CONSTRAINT "content_claim_targets_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_claim_targets" ADD CONSTRAINT "content_claim_targets_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_claim_targets" ADD CONSTRAINT "content_claim_targets_directive_id_moderation_directives_id_fk" FOREIGN KEY ("directive_id") REFERENCES "public"."moderation_directives"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_claim_counter_notices_due_idx" ON "content_claim_counter_notices" USING btree ("reinstate_at") WHERE "content_claim_counter_notices"."resolution" = 'pending' and "content_claim_counter_notices"."reinstate_at" is not null;--> statement-breakpoint
CREATE INDEX "content_claim_targets_application_id_idx" ON "content_claim_targets" USING btree ("application_id") WHERE "content_claim_targets"."application_id" is not null;--> statement-breakpoint
CREATE INDEX "content_claim_targets_author_user_id_idx" ON "content_claim_targets" USING btree ("author_user_id") WHERE "content_claim_targets"."author_user_id" is not null;--> statement-breakpoint
CREATE INDEX "content_claim_targets_directive_id_idx" ON "content_claim_targets" USING btree ("directive_id") WHERE "content_claim_targets"."directive_id" is not null;--> statement-breakpoint
ALTER TABLE "content_claim_counter_notices" ADD CONSTRAINT "content_claim_counter_notices_resolution_check" CHECK ("content_claim_counter_notices"."resolution" in ('pending', 'reinstated', 'suit_filed') and ("content_claim_counter_notices"."resolution" = 'pending') = ("content_claim_counter_notices"."resolved_at" is null));--> statement-breakpoint
ALTER TABLE "content_claim_counter_notices" ADD CONSTRAINT "content_claim_counter_notices_file_ids_check" CHECK (cardinality("content_claim_counter_notices"."file_ids") + cardinality("content_claim_counter_notices"."target_ids") between 1 and 50);--> statement-breakpoint
ALTER TABLE "content_claim_events" ADD CONSTRAINT "content_claim_events_action_check" CHECK ("content_claim_events"."action" in ('submitted', 'referred', 'review_started', 'targets_attached', 'targets_blocked', 'rejected', 'counter_notice_recorded', 'counter_notice_submitted', 'reinstated', 'upheld', 'note_added', 'auto_validated', 'auto_rejected_incomplete', 'directive_issued', 'directive_acked', 'reinstatement_scheduled', 'proof_of_suit_received', 'reinstated_by_schedule', 'jury_dispute_opened', 'jury_decided'));--> statement-breakpoint
ALTER TABLE "content_claim_targets" ADD CONSTRAINT "content_claim_targets_app_resource_check" CHECK (("content_claim_targets"."resolution" = 'app_resource') = ("content_claim_targets"."entity_type" is not null and "content_claim_targets"."entity_id" is not null));--> statement-breakpoint
ALTER TABLE "content_claim_targets" ADD CONSTRAINT "content_claim_targets_resolution_check" CHECK ("content_claim_targets"."resolution" in ('file', 'unresolved', 'app_resource'));--> statement-breakpoint
ALTER TABLE "moderation_mail_outbox" ADD CONSTRAINT "moderation_mail_outbox_purpose_check" CHECK ("moderation_mail_outbox"."purpose" in ('statement_of_reasons', 'statement_event', 'authority_order_acknowledgement', 'authority_order_effect', 'authority_order_rejected', 'dmca_notice_incomplete', 'dmca_claimant_update', 'repeat_infringer_warning'));