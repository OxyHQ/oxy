-- oxy:deploy-phase=pre
-- ADR 0074: every username is lowercase. This is the record of the ones that were not
-- (written by 0321 and 0322). A new table: nothing here locks a table anything reads.
CREATE TABLE "username_case_backfills" (
	"user_id" text PRIMARY KEY NOT NULL,
	"original_username" text NOT NULL,
	"username" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "username_case_backfills_case_only_check" CHECK ("username_case_backfills"."username" = lower("username_case_backfills"."original_username") and "username_case_backfills"."original_username" <> "username_case_backfills"."username")
);
--> statement-breakpoint
ALTER TABLE "username_case_backfills" ADD CONSTRAINT "username_case_backfills_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;