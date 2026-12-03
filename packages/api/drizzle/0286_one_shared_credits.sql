-- oxy:deploy-phase=pre
CREATE TABLE "one_credit_allocations" (
	"user_id" text NOT NULL,
	"lane" text NOT NULL,
	"operation_id" text NOT NULL,
	"position" bigint NOT NULL,
	"monthly_grant_id" text,
	"top_up_receipt_id" text,
	"credits" bigint NOT NULL,
	"charged" bigint,
	CONSTRAINT "one_credit_allocations_user_id_lane_operation_id_position_pk" PRIMARY KEY("user_id","lane","operation_id","position"),
	CONSTRAINT "one_credit_allocations_source_check" CHECK (num_nonnulls("one_credit_allocations"."monthly_grant_id", "one_credit_allocations"."top_up_receipt_id") = 1 and "one_credit_allocations"."credits" > 0 and "one_credit_allocations"."charged" between 0 and "one_credit_allocations"."credits")
);
--> statement-breakpoint
CREATE TABLE "one_credit_operations" (
	"user_id" text NOT NULL,
	"lane" text NOT NULL,
	"operation_id" text NOT NULL,
	"monthly_grant_id" text,
	"reserved" bigint NOT NULL,
	"held_until" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"requested_charge" bigint,
	"charged" bigint,
	CONSTRAINT "one_credit_operations_user_id_lane_operation_id_pk" PRIMARY KEY("user_id","lane","operation_id"),
	CONSTRAINT "one_credit_operations_lane_check" CHECK ("one_credit_operations"."lane" in ('alia', 'oxy_api')),
	CONSTRAINT "one_credit_operations_reserved_check" CHECK ("one_credit_operations"."reserved" > 0),
	CONSTRAINT "one_credit_operations_state_check" CHECK (
      ("one_credit_operations"."status" = 'held' and "one_credit_operations"."requested_charge" is null and "one_credit_operations"."charged" is null)
      or ("one_credit_operations"."status" = 'settled' and "one_credit_operations"."requested_charge" is not null and "one_credit_operations"."charged" is not null and "one_credit_operations"."charged" between 0 and "one_credit_operations"."requested_charge")
      or ("one_credit_operations"."status" = 'refunded' and "one_credit_operations"."requested_charge" is not null and "one_credit_operations"."charged" is not null and "one_credit_operations"."requested_charge" = 0 and "one_credit_operations"."charged" = 0)
    )
);
--> statement-breakpoint
CREATE TABLE "one_credit_top_ups" (
	"receipt_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"credits" bigint NOT NULL,
	"purchased_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "one_credit_top_ups_terms_check" CHECK ("one_credit_top_ups"."credits" > 0 and "one_credit_top_ups"."expires_at" > "one_credit_top_ups"."purchased_at")
);
--> statement-breakpoint
ALTER TABLE "one_credit_allocations" ADD CONSTRAINT "one_credit_allocations_monthly_grant_id_access_grants_id_fk" FOREIGN KEY ("monthly_grant_id") REFERENCES "public"."access_grants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "one_credit_allocations" ADD CONSTRAINT "one_credit_allocations_top_up_receipt_id_one_credit_top_ups_receipt_id_fk" FOREIGN KEY ("top_up_receipt_id") REFERENCES "public"."one_credit_top_ups"("receipt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "one_credit_allocations" ADD CONSTRAINT "one_credit_allocations_operation_fk" FOREIGN KEY ("user_id","lane","operation_id") REFERENCES "public"."one_credit_operations"("user_id","lane","operation_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "one_credit_operations" ADD CONSTRAINT "one_credit_operations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "one_credit_operations" ADD CONSTRAINT "one_credit_operations_monthly_grant_id_access_grants_id_fk" FOREIGN KEY ("monthly_grant_id") REFERENCES "public"."access_grants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "one_credit_top_ups" ADD CONSTRAINT "one_credit_top_ups_receipt_id_billing_transactions_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."billing_transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "one_credit_top_ups" ADD CONSTRAINT "one_credit_top_ups_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "one_credit_allocations_monthly_idx" ON "one_credit_allocations" USING btree ("monthly_grant_id");--> statement-breakpoint
CREATE INDEX "one_credit_allocations_top_up_idx" ON "one_credit_allocations" USING btree ("top_up_receipt_id");--> statement-breakpoint
CREATE INDEX "one_credit_top_ups_owner_idx" ON "one_credit_top_ups" USING btree ("user_id","expires_at");