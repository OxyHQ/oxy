-- oxy:deploy-phase=pre
CREATE TABLE "account_terms_notices" (
	"account_id" text NOT NULL,
	"version" text NOT NULL,
	"noticed_at" timestamp with time zone NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"dismissed_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"email_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "account_terms_notices_account_id_version_pk" PRIMARY KEY("account_id","version"),
	CONSTRAINT "account_terms_notices_effective_check" CHECK ("account_terms_notices"."effective_at" >= "account_terms_notices"."noticed_at")
);
--> statement-breakpoint
ALTER TABLE "account_terms_notices" ADD CONSTRAINT "account_terms_notices_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;