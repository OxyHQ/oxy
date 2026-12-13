-- oxy:deploy-phase=pre
--
-- A new, empty table and its index for Mention's Bluesky identities
-- (Mention docs/bluesky-native.md): nothing existing is rewritten or altered.
CREATE TABLE "atproto_identities" (
	"user_id" text PRIMARY KEY NOT NULL,
	"did" text,
	"handle" text,
	"rotation_key" text NOT NULL,
	"rotation_key_sealed" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "atproto_identities" ADD CONSTRAINT "atproto_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "atproto_identities_did_key" ON "atproto_identities" USING btree ("did");