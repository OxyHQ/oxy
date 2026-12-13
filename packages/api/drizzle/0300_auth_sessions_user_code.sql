-- oxy:deploy-phase=pre
-- The short code of a device sign-in (`userCode`, shown XXXX-XXXX): additive, a nullable column and its UNIQUE
-- constraint on a table holding about an hour of rows.
ALTER TABLE "auth_sessions" ADD COLUMN "user_code" text;--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_code_key" UNIQUE("user_code");