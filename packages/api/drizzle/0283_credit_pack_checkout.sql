-- oxy:deploy-phase=pre
CREATE TABLE "credit_pack_checkout_intents" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"product_id" text NOT NULL,
	"operation_key" text NOT NULL,
	"pack_id" text NOT NULL,
	"pack_version" integer NOT NULL,
	"credits" integer NOT NULL,
	"amount_minor_units" integer NOT NULL,
	"currency" text NOT NULL,
	"declared_country" text NOT NULL,
	"eu_consumer_charges_enabled" boolean NOT NULL,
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
	"closed_reason" text,
	"refund_id" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "credit_pack_checkout_amount" CHECK ("credit_pack_checkout_intents"."currency" = 'EUR' and "credit_pack_checkout_intents"."amount_minor_units" > 0 and "credit_pack_checkout_intents"."credits" > 0 and "credit_pack_checkout_intents"."pack_version" > 0),
	CONSTRAINT "credit_pack_checkout_binding" CHECK ("credit_pack_checkout_intents"."provider_session_id" is null or "credit_pack_checkout_intents"."customer_id" is not null),
	CONSTRAINT "credit_pack_checkout_state" CHECK ("credit_pack_checkout_intents"."state" in ('pending', 'closed', 'fulfilled') and ("credit_pack_checkout_intents"."state" = 'fulfilled') = ("credit_pack_checkout_intents"."paid_at" is not null) and ("credit_pack_checkout_intents"."state" = 'closed') = ("credit_pack_checkout_intents"."closed_reason" is not null) and ("credit_pack_checkout_intents"."paid_at" is null or "credit_pack_checkout_intents"."provider_session_id" is not null)),
	CONSTRAINT "credit_pack_checkout_closed_reason" CHECK ("credit_pack_checkout_intents"."closed_reason" is null or "credit_pack_checkout_intents"."closed_reason" in ('unpaid', 'country_unavailable', 'country_manual_refund'))
);
--> statement-breakpoint
ALTER TABLE "credit_pack_checkout_intents" ADD CONSTRAINT "credit_pack_checkout_intents_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_pack_checkout_operation" ON "credit_pack_checkout_intents" USING btree ("account_id","product_id","operation_key");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_pack_checkout_session" ON "credit_pack_checkout_intents" USING btree ("provider_session_id") WHERE "credit_pack_checkout_intents"."provider_session_id" is not null;--> statement-breakpoint
CREATE INDEX "credit_pack_checkout_pending" ON "credit_pack_checkout_intents" USING btree ("id") WHERE "credit_pack_checkout_intents"."state" = 'pending';