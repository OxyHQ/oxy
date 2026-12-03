-- oxy:deploy-phase=pre
ALTER TABLE "personal_plan_checkout_intents"
  DROP CONSTRAINT "personal_checkout_interval",
  ADD CONSTRAINT "personal_checkout_interval" CHECK ("billing_interval" IN ('month', 'year'));
