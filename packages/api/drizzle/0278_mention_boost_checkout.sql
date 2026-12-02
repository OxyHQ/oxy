-- oxy:deploy-phase=pre
CREATE TABLE "mention_boost_checkout_intents" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"operation_key" text NOT NULL,
	"post_id" text NOT NULL,
	"amount_minor_units" integer NOT NULL,
	"currency" text NOT NULL,
	"merchant_id" text NOT NULL,
	"application_id" text NOT NULL,
	"mode" text NOT NULL,
	"environment" text NOT NULL,
	"return_url" text NOT NULL,
	"tax_code" text NOT NULL,
	"customer_id" text,
	"provider_session_id" text,
	"provider_expires_at" timestamp with time zone NOT NULL,
	"immediate_start_terms_version" text NOT NULL,
	"immediate_start_accepted_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"state" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "mention_boost_checkout_eur" CHECK ("mention_boost_checkout_intents"."currency" = 'EUR' and "mention_boost_checkout_intents"."amount_minor_units" between 500 and 50000),
	CONSTRAINT "mention_boost_checkout_binding" CHECK ("mention_boost_checkout_intents"."provider_session_id" is null or "mention_boost_checkout_intents"."customer_id" is not null),
	CONSTRAINT "mention_boost_checkout_state" CHECK ("mention_boost_checkout_intents"."state" in ('pending', 'closed', 'fulfilled') and ("mention_boost_checkout_intents"."state" = 'fulfilled') = ("mention_boost_checkout_intents"."paid_at" is not null) and ("mention_boost_checkout_intents"."paid_at" is null or "mention_boost_checkout_intents"."provider_session_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "mention_boost_withdrawals" (
	"intent_id" text PRIMARY KEY NOT NULL,
	"withdrawal_id" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"undelivered_amount_micros" integer NOT NULL,
	"refund_amount_minor_units" integer NOT NULL,
	"refund_id" text,
	"state" text DEFAULT 'pending' NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"retry_after" timestamp with time zone NOT NULL,
	CONSTRAINT "mention_boost_withdrawal_state" CHECK ("mention_boost_withdrawals"."state" in ('pending', 'refunded', 'manual_review')),
	CONSTRAINT "mention_boost_withdrawal_amount" CHECK ("mention_boost_withdrawals"."undelivered_amount_micros" between 1 and 500000000 and "mention_boost_withdrawals"."refund_amount_minor_units" = ("mention_boost_withdrawals"."undelivered_amount_micros" + 5000) / 10000)
);
--> statement-breakpoint
ALTER TABLE "mention_boost_checkout_intents" ADD CONSTRAINT "mention_boost_checkout_intents_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention_boost_withdrawals" ADD CONSTRAINT "mention_boost_withdrawals_intent_id_mention_boost_checkout_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."mention_boost_checkout_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mention_boost_checkout_operation" ON "mention_boost_checkout_intents" USING btree ("account_id","operation_key");--> statement-breakpoint
CREATE UNIQUE INDEX "mention_boost_checkout_session" ON "mention_boost_checkout_intents" USING btree ("provider_session_id") WHERE "mention_boost_checkout_intents"."provider_session_id" is not null;--> statement-breakpoint
CREATE INDEX "mention_boost_checkout_pending" ON "mention_boost_checkout_intents" USING btree ("id") WHERE "mention_boost_checkout_intents"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "mention_boost_withdrawal_retry" ON "mention_boost_withdrawals" USING btree ("retry_after") WHERE "mention_boost_withdrawals"."acknowledged_at" is null or "mention_boost_withdrawals"."state" = 'pending' or ("mention_boost_withdrawals"."state" = 'manual_review' and "mention_boost_withdrawals"."refund_id" is null);