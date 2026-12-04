-- oxy:deploy-phase=pre
CREATE TABLE "aid_reviews" (
	"id" text PRIMARY KEY NOT NULL,
	"decision_id" text NOT NULL,
	"applicant_account_id" text NOT NULL,
	"consent_version" text NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"activity" jsonb,
	"remote_review_id" text,
	"status" text DEFAULT 'sending' NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"jury" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"appealable_until" timestamp with time zone,
	"sync_after" timestamp with time zone,
	"delete_data_after" timestamp with time zone,
	"data_deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "aid_reviews_status_check" CHECK ("aid_reviews"."status" in ('sending', 'in_review', 'decided')),
	CONSTRAINT "aid_reviews_round_check" CHECK ("aid_reviews"."round" in (1, 2)),
	CONSTRAINT "aid_reviews_remote_check" CHECK ("aid_reviews"."status" = 'sending' or "aid_reviews"."remote_review_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "aid_reviews" ADD CONSTRAINT "aid_reviews_decision_id_aid_decisions_id_fk" FOREIGN KEY ("decision_id") REFERENCES "public"."aid_decisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aid_reviews" ADD CONSTRAINT "aid_reviews_applicant_account_id_users_id_fk" FOREIGN KEY ("applicant_account_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "aid_reviews_decision_key" ON "aid_reviews" USING btree ("decision_id");--> statement-breakpoint
CREATE INDEX "aid_reviews_applicant_idx" ON "aid_reviews" USING btree ("applicant_account_id");--> statement-breakpoint
CREATE INDEX "aid_reviews_sync_idx" ON "aid_reviews" USING btree ("sync_after") WHERE "aid_reviews"."sync_after" is not null;--> statement-breakpoint
CREATE INDEX "aid_reviews_delete_idx" ON "aid_reviews" USING btree ("delete_data_after") WHERE "aid_reviews"."delete_data_after" is not null;