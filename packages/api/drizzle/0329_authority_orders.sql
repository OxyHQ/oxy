-- oxy:deploy-phase=pre
-- DSA art. 9 and 10 orders from public authorities (docs/moderation/legal-flows-design.md §2): the order,
-- its targets, its append-only log and the territorial restriction of an Oxy file.
CREATE TABLE "authority_order_events" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"type" text NOT NULL,
	"actor_user_id" text,
	"details" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "authority_order_events_type_check" CHECK ("authority_order_events"."type" in ('received', 'acknowledged', 'target_resolved', 'applied', 'directive_issued', 'directive_acked', 'user_notified', 'user_notice_withheld', 'user_notice_released', 'effect_confirmed', 'information_provided', 'rejected', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "authority_order_targets" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"url" text NOT NULL,
	"resolution" text NOT NULL,
	"file_id" text,
	"application_id" text,
	"entity_type" text,
	"entity_id" text,
	"directive_id" text,
	"author_user_id" text,
	"statement_id" text,
	"enforced_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "authority_order_targets_resolution_check" CHECK ("authority_order_targets"."resolution" in ('file', 'app_resource', 'unresolved') and ("authority_order_targets"."resolution" = 'app_resource') = ("authority_order_targets"."entity_type" is not null and "authority_order_targets"."entity_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "authority_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"reference" text NOT NULL,
	"kind" text NOT NULL,
	"authority_id" text NOT NULL,
	"authority_name" text NOT NULL,
	"member_state" text NOT NULL,
	"submitted_by_user_id" text,
	"contact_email_ciphertext" text NOT NULL,
	"order_reference" text NOT NULL,
	"legal_basis" text NOT NULL,
	"reasons" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"deadline_at" timestamp with time zone,
	"territorial_scope" text[] NOT NULL,
	"action" text NOT NULL,
	"worldwide_justification" text,
	"user_notice" text DEFAULT 'allowed' NOT NULL,
	"notify_after" timestamp with time zone,
	"information_subject_user_id" text,
	"information_requested" text,
	"state" text DEFAULT 'received' NOT NULL,
	"rejected_reason" text,
	"applied_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "authority_orders_kind_check" CHECK ("authority_orders"."kind" in ('illegal_content', 'information')),
	CONSTRAINT "authority_orders_state_check" CHECK ("authority_orders"."state" in ('received', 'applying', 'applied', 'confirmed', 'rejected') and ("authority_orders"."state" = 'rejected') = ("authority_orders"."rejected_reason" is not null)),
	CONSTRAINT "authority_orders_action_check" CHECK ("authority_orders"."action" in ('geo_restrict', 'remove') and ("authority_orders"."action" = 'remove') = ("authority_orders"."worldwide_justification" is not null)),
	CONSTRAINT "authority_orders_notice_check" CHECK ("authority_orders"."user_notice" in ('allowed', 'delayed', 'prohibited') and ("authority_orders"."user_notice" = 'delayed') = ("authority_orders"."notify_after" is not null)),
	CONSTRAINT "authority_orders_information_check" CHECK (("authority_orders"."kind" = 'information') = ("authority_orders"."information_requested" is not null)),
	CONSTRAINT "authority_orders_scope_check" CHECK (cardinality("authority_orders"."territorial_scope") between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "file_geo_restrictions" (
	"id" text PRIMARY KEY NOT NULL,
	"file_id" text NOT NULL,
	"countries" text[] NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"applied_at" timestamp with time zone,
	"lifted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "file_geo_restrictions_countries_check" CHECK (cardinality("file_geo_restrictions"."countries") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "moderation_mail_outbox" DROP CONSTRAINT "moderation_mail_outbox_purpose_check";--> statement-breakpoint
ALTER TABLE "authority_order_events" ADD CONSTRAINT "authority_order_events_order_id_authority_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."authority_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authority_order_targets" ADD CONSTRAINT "authority_order_targets_order_id_authority_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."authority_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authority_order_targets" ADD CONSTRAINT "authority_order_targets_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authority_order_targets" ADD CONSTRAINT "authority_order_targets_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authority_order_targets" ADD CONSTRAINT "authority_order_targets_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authority_order_targets" ADD CONSTRAINT "authority_order_targets_statement_id_statements_of_reasons_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."statements_of_reasons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD CONSTRAINT "authority_orders_submitted_by_user_id_users_id_fk" FOREIGN KEY ("submitted_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD CONSTRAINT "authority_orders_information_subject_user_id_users_id_fk" FOREIGN KEY ("information_subject_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_geo_restrictions" ADD CONSTRAINT "file_geo_restrictions_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "authority_order_events_order_id_idx" ON "authority_order_events" USING btree ("order_id","created_at","id");--> statement-breakpoint
CREATE INDEX "authority_order_targets_order_id_idx" ON "authority_order_targets" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "authority_order_targets_directive_id_idx" ON "authority_order_targets" USING btree ("directive_id") WHERE "authority_order_targets"."directive_id" is not null;--> statement-breakpoint
CREATE INDEX "authority_order_targets_file_id_idx" ON "authority_order_targets" USING btree ("file_id") WHERE "authority_order_targets"."file_id" is not null;--> statement-breakpoint
CREATE INDEX "authority_order_targets_application_id_idx" ON "authority_order_targets" USING btree ("application_id") WHERE "authority_order_targets"."application_id" is not null;--> statement-breakpoint
CREATE INDEX "authority_order_targets_author_user_id_idx" ON "authority_order_targets" USING btree ("author_user_id") WHERE "authority_order_targets"."author_user_id" is not null;--> statement-breakpoint
CREATE INDEX "authority_order_targets_statement_id_idx" ON "authority_order_targets" USING btree ("statement_id") WHERE "authority_order_targets"."statement_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "authority_orders_reference_key" ON "authority_orders" USING btree ("reference");--> statement-breakpoint
CREATE UNIQUE INDEX "authority_orders_authority_order_key" ON "authority_orders" USING btree ("authority_id","order_reference");--> statement-breakpoint
CREATE INDEX "authority_orders_open_idx" ON "authority_orders" USING btree ("updated_at") WHERE "authority_orders"."state" in ('received', 'applying', 'applied');--> statement-breakpoint
CREATE INDEX "authority_orders_authority_received_idx" ON "authority_orders" USING btree ("authority_id","received_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "authority_orders_submitted_by_user_id_idx" ON "authority_orders" USING btree ("submitted_by_user_id") WHERE "authority_orders"."submitted_by_user_id" is not null;--> statement-breakpoint
CREATE INDEX "authority_orders_information_subject_idx" ON "authority_orders" USING btree ("information_subject_user_id") WHERE "authority_orders"."information_subject_user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "file_geo_restrictions_source_file_key" ON "file_geo_restrictions" USING btree ("source_type","source_id","file_id");--> statement-breakpoint
CREATE INDEX "file_geo_restrictions_file_id_active_idx" ON "file_geo_restrictions" USING btree ("file_id") WHERE "file_geo_restrictions"."lifted_at" is null;--> statement-breakpoint
CREATE INDEX "file_geo_restrictions_unapplied_idx" ON "file_geo_restrictions" USING btree ("created_at") WHERE "file_geo_restrictions"."lifted_at" is null and "file_geo_restrictions"."applied_at" is null;--> statement-breakpoint
ALTER TABLE "moderation_mail_outbox" ADD CONSTRAINT "moderation_mail_outbox_purpose_check" CHECK ("moderation_mail_outbox"."purpose" in ('statement_of_reasons', 'statement_event', 'authority_order_acknowledgement', 'authority_order_effect', 'authority_order_rejected', 'dmca_notice_incomplete', 'dmca_claimant_update', 'repeat_infringer_warning', 'authority_order_user_notice'));
--> statement-breakpoint
-- The log of what happened to an order is append-only: an entry that can be edited is not one.
-- 23514 so `isCheckViolation` reads it like any CHECK.
CREATE FUNCTION authority_order_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'authority_order_events is append-only: record a new event instead of editing one'
    USING ERRCODE = '23514';
END $$;--> statement-breakpoint
CREATE TRIGGER authority_order_events_immutable BEFORE UPDATE OR DELETE ON authority_order_events
  FOR EACH ROW EXECUTE FUNCTION authority_order_events_immutable();
