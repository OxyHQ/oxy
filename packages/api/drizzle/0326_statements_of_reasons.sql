-- oxy:deploy-phase=pre
-- DSA art. 17 statements of reasons, the legal-moderation mail outbox and the directives Oxy
-- sends applications (docs/moderation/legal-flows-design.md). The statement and its events are
-- append-only: the triggers at the end refuse an edit.
CREATE TABLE "moderation_directives" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"scope_countries" text[],
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"statement_id" text,
	"effective_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"supersedes_id" text,
	"acked_at" timestamp with time zone,
	"ack" jsonb,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "moderation_directives_action_check" CHECK ("moderation_directives"."action" in ('restrict', 'geo_restrict', 'restore')),
	CONSTRAINT "moderation_directives_scope_check" CHECK (("moderation_directives"."action" = 'geo_restrict') = ("moderation_directives"."scope_countries" is not null) and ("moderation_directives"."scope_countries" is null or cardinality("moderation_directives"."scope_countries") between 1 and 250)),
	CONSTRAINT "moderation_directives_supersedes_check" CHECK (("moderation_directives"."action" = 'restore') = ("moderation_directives"."supersedes_id" is not null)),
	CONSTRAINT "moderation_directives_ack_check" CHECK (("moderation_directives"."acked_at" is null) = ("moderation_directives"."ack" is null))
);
--> statement-breakpoint
CREATE TABLE "moderation_mail_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"to_user_id" text,
	"to_address_ciphertext" text,
	"subject" text NOT NULL,
	"body_text" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_ref_id" text NOT NULL,
	"send_after" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"claimed_by" text,
	"sent_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "moderation_mail_outbox_purpose_check" CHECK ("moderation_mail_outbox"."purpose" in ('statement_of_reasons', 'statement_event', 'authority_order_acknowledgement', 'authority_order_effect', 'authority_order_rejected', 'dmca_notice_incomplete')),
	CONSTRAINT "moderation_mail_outbox_recipient_check" CHECK (("moderation_mail_outbox"."to_user_id" is not null) <> ("moderation_mail_outbox"."to_address_ciphertext" is not null)),
	CONSTRAINT "moderation_mail_outbox_attempts_check" CHECK ("moderation_mail_outbox"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "statement_of_reasons_events" (
	"id" text PRIMARY KEY NOT NULL,
	"statement_id" text NOT NULL,
	"type" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "statement_of_reasons_events_type_check" CHECK ("statement_of_reasons_events"."type" in ('contest_opened', 'contest_decided', 'restriction_lifted', 'notice_released'))
);
--> statement-breakpoint
CREATE TABLE "statements_of_reasons" (
	"id" text PRIMARY KEY NOT NULL,
	"reference" text NOT NULL,
	"source_application_id" text,
	"idempotency_key" text NOT NULL,
	"request_digest" text NOT NULL,
	"subject_user_id" text,
	"restriction_type" text NOT NULL,
	"trigger" text NOT NULL,
	"decision_basis" text NOT NULL,
	"detection_automated" boolean NOT NULL,
	"decision_automated" boolean NOT NULL,
	"ground_kind" text NOT NULL,
	"ground_code" text NOT NULL,
	"legal_ground" text,
	"terms_ground" text,
	"facts" text NOT NULL,
	"content_summary" text,
	"content_ref" jsonb,
	"territorial_scope" text[],
	"effective_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"contest" jsonb NOT NULL,
	"redress" jsonb NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"notice" text DEFAULT 'deliver' NOT NULL,
	"deliver_after" timestamp with time zone,
	"language" text DEFAULT 'en' NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "statements_of_reasons_restriction_type_check" CHECK ("statements_of_reasons"."restriction_type" in ('content_removed', 'content_disabled', 'content_demoted', 'content_geo_restricted', 'account_limited', 'account_suspended', 'account_terminated')),
	CONSTRAINT "statements_of_reasons_trigger_check" CHECK ("statements_of_reasons"."trigger" in ('jury_verdict', 'content_claim', 'file_block', 'authority_order', 'repeat_infringer', 'application_decision')),
	CONSTRAINT "statements_of_reasons_decision_basis_check" CHECK ("statements_of_reasons"."decision_basis" in ('automated', 'jury', 'authority', 'staff')),
	CONSTRAINT "statements_of_reasons_ground_kind_check" CHECK ("statements_of_reasons"."ground_kind" in ('illegal_content', 'terms_violation')),
	CONSTRAINT "statements_of_reasons_notice_check" CHECK ("statements_of_reasons"."notice" in ('deliver', 'delayed', 'withheld') and ("statements_of_reasons"."notice" = 'delayed') = ("statements_of_reasons"."deliver_after" is not null)),
	CONSTRAINT "statements_of_reasons_ground_check" CHECK (("statements_of_reasons"."ground_kind" = 'illegal_content' and "statements_of_reasons"."legal_ground" is not null) or ("statements_of_reasons"."ground_kind" = 'terms_violation' and "statements_of_reasons"."terms_ground" is not null)),
	CONSTRAINT "statements_of_reasons_automation_check" CHECK (("statements_of_reasons"."decision_basis" = 'automated') = "statements_of_reasons"."decision_automated"),
	CONSTRAINT "statements_of_reasons_authority_contest_check" CHECK (("statements_of_reasons"."decision_basis" = 'authority') = ("statements_of_reasons"."contest"->>'kind' = 'authority_redress')),
	CONSTRAINT "statements_of_reasons_content_check" CHECK ((left("statements_of_reasons"."restriction_type", 8) = 'account_') = ("statements_of_reasons"."content_ref" is null)),
	CONSTRAINT "statements_of_reasons_scope_check" CHECK ("statements_of_reasons"."territorial_scope" is null or cardinality("statements_of_reasons"."territorial_scope") between 1 and 250)
);
--> statement-breakpoint
ALTER TABLE "moderation_directives" ADD CONSTRAINT "moderation_directives_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_directives" ADD CONSTRAINT "moderation_directives_statement_id_statements_of_reasons_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."statements_of_reasons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_directives" ADD CONSTRAINT "moderation_directives_supersedes_id_moderation_directives_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."moderation_directives"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_mail_outbox" ADD CONSTRAINT "moderation_mail_outbox_to_user_id_users_id_fk" FOREIGN KEY ("to_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_of_reasons_events" ADD CONSTRAINT "statement_of_reasons_events_statement_id_statements_of_reasons_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."statements_of_reasons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statements_of_reasons" ADD CONSTRAINT "statements_of_reasons_source_application_id_applications_id_fk" FOREIGN KEY ("source_application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statements_of_reasons" ADD CONSTRAINT "statements_of_reasons_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "moderation_directives_application_id_idx" ON "moderation_directives" USING btree ("application_id","id");--> statement-breakpoint
CREATE INDEX "moderation_directives_entity_idx" ON "moderation_directives" USING btree ("application_id","entity_type","entity_id","id");--> statement-breakpoint
CREATE INDEX "moderation_directives_source_idx" ON "moderation_directives" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "moderation_directives_unacked_idx" ON "moderation_directives" USING btree ("application_id","id") WHERE "moderation_directives"."acked_at" is null;--> statement-breakpoint
CREATE INDEX "moderation_mail_outbox_due_idx" ON "moderation_mail_outbox" USING btree ("next_attempt_at") WHERE "moderation_mail_outbox"."sent_at" is null and "moderation_mail_outbox"."failed_at" is null;--> statement-breakpoint
CREATE INDEX "moderation_mail_outbox_subject_idx" ON "moderation_mail_outbox" USING btree ("subject_type","subject_ref_id");--> statement-breakpoint
CREATE INDEX "moderation_mail_outbox_to_user_idx" ON "moderation_mail_outbox" USING btree ("to_user_id") WHERE "moderation_mail_outbox"."to_user_id" is not null;--> statement-breakpoint
CREATE INDEX "moderation_mail_outbox_created_at_idx" ON "moderation_mail_outbox" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "statement_of_reasons_events_idempotency_key" ON "statement_of_reasons_events" USING btree ("statement_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "statement_of_reasons_events_statement_idx" ON "statement_of_reasons_events" USING btree ("statement_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "statements_of_reasons_reference_key" ON "statements_of_reasons" USING btree ("reference");--> statement-breakpoint
CREATE UNIQUE INDEX "statements_of_reasons_idempotency_key" ON "statements_of_reasons" USING btree (coalesce("source_application_id", ''),"idempotency_key");--> statement-breakpoint
CREATE INDEX "statements_of_reasons_subject_created_idx" ON "statements_of_reasons" USING btree ("subject_user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "statements_of_reasons"."subject_user_id" is not null;--> statement-breakpoint
CREATE INDEX "statements_of_reasons_source_idx" ON "statements_of_reasons" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "statements_of_reasons_source_application_idx" ON "statements_of_reasons" USING btree ("source_application_id") WHERE "statements_of_reasons"."source_application_id" is not null;
--> statement-breakpoint
-- A statement is the audit record: it is never edited or deleted. The one change allowed is a
-- foreign key going to NULL (`ON DELETE SET NULL`) when the account or the application it names
-- is deleted, so the statement survives anonymised. 23514 so `isCheckViolation` reads it like
-- any CHECK.
CREATE FUNCTION statements_of_reasons_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - ARRAY['subject_user_id', 'source_application_id'])
         = (to_jsonb(OLD) - ARRAY['subject_user_id', 'source_application_id'])
     AND (NEW.subject_user_id IS NULL OR NEW.subject_user_id = OLD.subject_user_id)
     AND (NEW.source_application_id IS NULL OR NEW.source_application_id = OLD.source_application_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only: record a new event instead of editing a statement', TG_TABLE_NAME
    USING ERRCODE = '23514';
END $$;--> statement-breakpoint
CREATE TRIGGER statements_of_reasons_immutable BEFORE UPDATE OR DELETE ON statements_of_reasons
  FOR EACH ROW EXECUTE FUNCTION statements_of_reasons_immutable();--> statement-breakpoint
CREATE FUNCTION statement_of_reasons_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'statement_of_reasons_events is append-only: record a new event instead of editing one'
    USING ERRCODE = '23514';
END $$;--> statement-breakpoint
CREATE TRIGGER statement_of_reasons_events_immutable BEFORE UPDATE OR DELETE ON statement_of_reasons_events
  FOR EACH ROW EXECUTE FUNCTION statement_of_reasons_events_immutable();--> statement-breakpoint
-- A directive is versioned, not edited: the application's acknowledgement (once) and the
-- statement id Oxy fills in when the author is known are the only things that change.
CREATE FUNCTION moderation_directives_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['acked_at', 'ack', 'statement_id'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['acked_at', 'ack', 'statement_id'])
     OR (OLD.acked_at IS NOT NULL AND NEW.acked_at IS DISTINCT FROM OLD.acked_at)
     OR (OLD.statement_id IS NOT NULL AND NEW.statement_id IS NOT NULL AND NEW.statement_id <> OLD.statement_id) THEN
    RAISE EXCEPTION 'moderation_directives is append-only: issue a new directive instead of editing one'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER moderation_directives_guard BEFORE UPDATE ON moderation_directives
  FOR EACH ROW EXECUTE FUNCTION moderation_directives_guard();
