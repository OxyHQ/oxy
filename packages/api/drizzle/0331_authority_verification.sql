-- oxy:deploy-phase=pre
-- oxy:lock-review=authority_orders and moderation_mail_outbox are new and hold no row in production (no authority could send an order before this release), so the rebuilt CHECKs and the new foreign key scan nothing
-- Authority order verification and DSA art. 9(2) validation (docs/moderation/legal-flows-design.md §2.4-2.5):
-- an order may wait (pending_verification, needs_information), and says who sent it and whether a callback
-- through the authority's published contact confirmed it.
ALTER TABLE "authority_order_events" DROP CONSTRAINT "authority_order_events_type_check";--> statement-breakpoint
ALTER TABLE "authority_orders" DROP CONSTRAINT "authority_orders_state_check";--> statement-breakpoint
ALTER TABLE "authority_orders" DROP CONSTRAINT "authority_orders_information_check";--> statement-breakpoint
ALTER TABLE "authority_orders" DROP CONSTRAINT "authority_orders_scope_check";--> statement-breakpoint
ALTER TABLE "moderation_mail_outbox" DROP CONSTRAINT "moderation_mail_outbox_purpose_check";--> statement-breakpoint
DROP INDEX "authority_orders_authority_order_key";--> statement-breakpoint
ALTER TABLE "authority_orders" ALTER COLUMN "authority_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "authority_orders" ALTER COLUMN "legal_basis" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "authority_orders" ALTER COLUMN "reasons" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "authority_orders" ALTER COLUMN "issued_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "authority_orders" ALTER COLUMN "territorial_scope" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "redress_information" text;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "missing_elements" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "sender_email_domain" text DEFAULT '' NOT NULL;--> statement-breakpoint
-- Rows from before this migration have no sender domain to record; the column is required from here on, with no default.
ALTER TABLE "authority_orders" ALTER COLUMN "sender_email_domain" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "verification_status" text DEFAULT 'unverified' NOT NULL;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "sender_domain_official" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "sender_domain_matches_authority" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "eidas_signature_valid" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "eidas_evidence_ref" text;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "callback_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "callback_confirmed_by" text;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "callback_contact_url" text;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "callback_contact_source" text;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD COLUMN "callback_note" text;--> statement-breakpoint
ALTER TABLE "authority_orders" ADD CONSTRAINT "authority_orders_authority_id_authorities_id_fk" FOREIGN KEY ("authority_id") REFERENCES "public"."authorities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "authority_orders_sender_domain_idx" ON "authority_orders" USING btree ("sender_email_domain") WHERE "authority_orders"."authority_id" is null;--> statement-breakpoint
CREATE INDEX "authority_orders_authority_id_idx" ON "authority_orders" USING btree ("authority_id") WHERE "authority_orders"."authority_id" is not null;--> statement-breakpoint
CREATE INDEX "authority_orders_waiting_idx" ON "authority_orders" USING btree ("updated_at") WHERE "authority_orders"."state" in ('pending_verification', 'needs_information');--> statement-breakpoint
CREATE UNIQUE INDEX "authority_orders_authority_order_key" ON "authority_orders" USING btree (coalesce("authority_id", 'sender:' || "sender_email_domain"),"order_reference");--> statement-breakpoint
ALTER TABLE "authority_order_events" ADD CONSTRAINT "authority_order_events_type_check" CHECK ("authority_order_events"."type" in ('received', 'acknowledged', 'target_resolved', 'applied', 'directive_issued', 'directive_acked', 'user_notified', 'user_notice_withheld', 'user_notice_released', 'effect_confirmed', 'information_provided', 'rejected', 'failed', 'pending_verification', 'verification_updated', 'callback_confirmed', 'authority_registered', 'needs_information', 'information_supplemented', 'legal_notified'));--> statement-breakpoint
ALTER TABLE "authority_orders" ADD CONSTRAINT "authority_orders_verification_check" CHECK ("authority_orders"."verification_status" in ('unverified', 'email_domain_matched', 'eidas_signature_valid', 'callback_confirmed', 'verified', 'rejected'));--> statement-breakpoint
ALTER TABLE "authority_orders" ADD CONSTRAINT "authority_orders_callback_check" CHECK (("authority_orders"."callback_confirmed_at" is null) = ("authority_orders"."callback_contact_source" is null) and ("authority_orders"."callback_confirmed_at" is null) = ("authority_orders"."callback_contact_url" is null) and ("authority_orders"."callback_confirmed_at" is null) = ("authority_orders"."callback_confirmed_by" is null) and ("authority_orders"."callback_confirmed_at" is null or "authority_orders"."authority_id" is not null));--> statement-breakpoint
ALTER TABLE "authority_orders" ADD CONSTRAINT "authority_orders_applied_check" CHECK ("authority_orders"."state" not in ('applying', 'applied', 'confirmed') or ("authority_orders"."verification_status" = 'verified' and cardinality("authority_orders"."missing_elements") = 0));--> statement-breakpoint
ALTER TABLE "authority_orders" ADD CONSTRAINT "authority_orders_state_check" CHECK ("authority_orders"."state" in ('received', 'pending_verification', 'needs_information', 'applying', 'applied', 'confirmed', 'rejected') and ("authority_orders"."state" = 'rejected') = ("authority_orders"."rejected_reason" is not null));--> statement-breakpoint
ALTER TABLE "authority_orders" ADD CONSTRAINT "authority_orders_information_check" CHECK ("authority_orders"."information_requested" is null or "authority_orders"."kind" = 'information');--> statement-breakpoint
ALTER TABLE "authority_orders" ADD CONSTRAINT "authority_orders_scope_check" CHECK ("authority_orders"."territorial_scope" is null or cardinality("authority_orders"."territorial_scope") between 1 and 60);--> statement-breakpoint
ALTER TABLE "moderation_mail_outbox" ADD CONSTRAINT "moderation_mail_outbox_purpose_check" CHECK ("moderation_mail_outbox"."purpose" in ('statement_of_reasons', 'statement_event', 'authority_order_acknowledgement', 'authority_order_effect', 'authority_order_rejected', 'dmca_notice_incomplete', 'dmca_claimant_update', 'repeat_infringer_warning', 'authority_order_user_notice', 'authority_order_needs_information', 'authority_order_legal_notice'));