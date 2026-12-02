-- oxy:deploy-phase=pre
CREATE TABLE "mention_plus_withdrawals" (
	"source_id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"refund_minor_units" bigint NOT NULL,
	"refund_id" text,
	"settled_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	"retry_after" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "personal_plan_checkout_intents" ADD COLUMN "immediate_start_terms_version" text;--> statement-breakpoint
ALTER TABLE "personal_plan_checkout_intents" ADD COLUMN "immediate_start_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mention_plus_withdrawals" ADD CONSTRAINT "mention_plus_withdrawals_source_id_access_subscription_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."access_subscription_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention_plus_withdrawals" ADD CONSTRAINT "mention_plus_withdrawals_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mention_plus_withdrawal_retry_idx" ON "mention_plus_withdrawals" USING btree ("retry_after");--> statement-breakpoint
ALTER TABLE "personal_plan_checkout_intents" ADD CONSTRAINT "personal_checkout_immediate_start" CHECK (("personal_plan_checkout_intents"."immediate_start_terms_version" is null) = ("personal_plan_checkout_intents"."immediate_start_accepted_at" is null));