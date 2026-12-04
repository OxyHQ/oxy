-- oxy:deploy-phase=pre
CREATE TABLE "aid_decisions" (
	"id" text PRIMARY KEY NOT NULL,
	"program_key" text NOT NULL,
	"program_name" text NOT NULL,
	"applicant_account_id" text NOT NULL,
	"outcome" text NOT NULL,
	"criteria_version" text NOT NULL,
	"rules" jsonb NOT NULL,
	"reason" text NOT NULL,
	"language" text NOT NULL,
	"signed_by_account_id" text,
	"supersedes_decision_id" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "aid_decisions_outcome_check" CHECK ("aid_decisions"."outcome" in ('granted', 'denied')),
	CONSTRAINT "aid_decisions_denial_signed_check" CHECK ("aid_decisions"."outcome" <> 'denied' or "aid_decisions"."signed_by_account_id" is not null),
	CONSTRAINT "aid_decisions_rules_check" CHECK (jsonb_array_length("aid_decisions"."rules") >= 1)
);
--> statement-breakpoint
ALTER TABLE "aid_decisions" ADD CONSTRAINT "aid_decisions_applicant_account_id_users_id_fk" FOREIGN KEY ("applicant_account_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aid_decisions" ADD CONSTRAINT "aid_decisions_supersedes_decision_id_aid_decisions_id_fk" FOREIGN KEY ("supersedes_decision_id") REFERENCES "public"."aid_decisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "aid_decisions_applicant_idx" ON "aid_decisions" USING btree ("applicant_account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "aid_decisions_supersedes_key" ON "aid_decisions" USING btree ("supersedes_decision_id");