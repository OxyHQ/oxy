-- oxy:deploy-phase=pre
ALTER TABLE "personal_plan_checkout_intents" ADD COLUMN "switch_from_source_id" text;--> statement-breakpoint
ALTER TABLE "personal_plan_checkout_intents" ADD COLUMN "switch_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "personal_plan_checkout_intents" ADD CONSTRAINT "personal_checkout_switch_source_fk" FOREIGN KEY ("switch_from_source_id","subject_account_id") REFERENCES "public"."access_subscription_sources"("id","beneficiary_account_id") ON DELETE restrict ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "personal_plan_checkout_intents" ADD CONSTRAINT "personal_checkout_switch_shape" CHECK (("personal_plan_checkout_intents"."switch_from_source_id" is null or ("personal_plan_checkout_intents"."price_kind" = 'oxy_one' and "personal_plan_checkout_intents"."price_provider" = 'peable'))
        and ("personal_plan_checkout_intents"."switch_completed_at" is null or ("personal_plan_checkout_intents"."state" = 'fulfilled' and "personal_plan_checkout_intents"."switch_from_source_id" is not null))) NOT VALID;
