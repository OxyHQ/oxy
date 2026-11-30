-- oxy:deploy-phase=pre
-- The vouch-responsibility cascade stores which decision a penalty descends from
-- (caused_by) and how many hops from the proven-fake subject (depth). Both
-- columns are nullable with no default, so adding them rewrites nothing. The
-- partial unique index only covers rows with caused_by set, so it is empty when
-- built; the CHECK is added NOT VALID and validated after, as in 0270.
ALTER TABLE "reputation_transactions" ADD COLUMN "caused_by" text;--> statement-breakpoint
ALTER TABLE "reputation_transactions" ADD COLUMN "depth" smallint;--> statement-breakpoint
CREATE UNIQUE INDEX "reputation_transactions_caused_by_user_key" ON "reputation_transactions" USING btree ("caused_by","user_id") WHERE "reputation_transactions"."caused_by" is not null and "reputation_transactions"."reversed_transaction_id" is null;--> statement-breakpoint
ALTER TABLE "reputation_transactions" ADD CONSTRAINT "reputation_transactions_depth_check" CHECK ("reputation_transactions"."depth" is null or "reputation_transactions"."depth" between 1 and 3) NOT VALID;--> statement-breakpoint
ALTER TABLE "reputation_transactions" VALIDATE CONSTRAINT "reputation_transactions_depth_check";