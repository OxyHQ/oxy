-- oxy:deploy-phase=pre
CREATE TABLE "identity_signal_outbox" (
	"user_id" text PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"due_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"claimed_by" text,
	"reported_outside" boolean DEFAULT false NOT NULL,
	"sent_digest" text,
	"last_status" integer,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "identity_signal_outbox" ADD CONSTRAINT "identity_signal_outbox_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "identity_signal_outbox_due_at_idx" ON "identity_signal_outbox" USING btree ("due_at") WHERE "identity_signal_outbox"."due_at" is not null;