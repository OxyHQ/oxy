-- oxy:deploy-phase=pre
ALTER TABLE "personal_plan_checkout_intents" VALIDATE CONSTRAINT "personal_checkout_switch_source_fk";
--> statement-breakpoint
ALTER TABLE "personal_plan_checkout_intents" VALIDATE CONSTRAINT "personal_checkout_switch_shape";
