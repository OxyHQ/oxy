-- oxy:deploy-phase=pre
-- Widens the order currency to EUR or USD: every existing row (EUR) still holds.
ALTER TABLE "credit_pack_checkout_intents" DROP CONSTRAINT "credit_pack_checkout_amount";--> statement-breakpoint
ALTER TABLE "credit_pack_checkout_intents" ADD CONSTRAINT "credit_pack_checkout_amount" CHECK ("credit_pack_checkout_intents"."currency" in ('EUR', 'USD') and "credit_pack_checkout_intents"."amount_minor_units" > 0 and "credit_pack_checkout_intents"."credits" > 0 and "credit_pack_checkout_intents"."pack_version" > 0);