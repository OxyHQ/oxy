-- oxy:deploy-phase=pre
-- What a push token is a token OF, so the sender picks the push service by it and never by the token's shape: `expo` (an Expo
-- push token, the Expo apps) or `fcm` (a Firebase Cloud Messaging registration token, a Bloom app on Android). Every row before
-- this is an Expo token, which the constant default says without rewriting the table (PG 11+: a metadata-only change).
ALTER TABLE "push_tokens" ADD COLUMN "service" text DEFAULT 'expo' NOT NULL;--> statement-breakpoint
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_service_check" CHECK ("push_tokens"."service" in ('expo', 'fcm'));
