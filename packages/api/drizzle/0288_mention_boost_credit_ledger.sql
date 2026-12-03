-- oxy:deploy-phase=pre
CREATE TABLE "mention_boost_credit_equivalents" (
	"grant_id" text NOT NULL,
	"currency" text NOT NULL,
	"amount_minor_units" integer NOT NULL,
	CONSTRAINT "mention_boost_credit_equivalents_grant_id_currency_pk" PRIMARY KEY("grant_id","currency"),
	CONSTRAINT "mention_boost_credit_equivalents_currency" CHECK ("mention_boost_credit_equivalents"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "mention_boost_credit_equivalents_amount" CHECK ("mention_boost_credit_equivalents"."amount_minor_units" > 0)
);
--> statement-breakpoint
CREATE TABLE "mention_boost_credit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"receipt_id" text,
	"kind" text NOT NULL,
	"units" bigint NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mention_boost_credit_events_once" UNIQUE NULLS NOT DISTINCT("grant_id","receipt_id","kind"),
	CONSTRAINT "mention_boost_credit_events_kind" CHECK ("mention_boost_credit_events"."kind" in ('issued', 'held', 'settled', 'released', 'expired')),
	CONSTRAINT "mention_boost_credit_events_amount" CHECK ("mention_boost_credit_events"."units" > 0)
);
--> statement-breakpoint
CREATE TABLE "mention_boost_credit_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"organisation_id" text NOT NULL,
	"subscription_source_id" text NOT NULL,
	"offer_id" text NOT NULL,
	"offer_version" integer NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"usd_amount_minor_units" integer NOT NULL,
	"total_units" bigint NOT NULL,
	"available_units" bigint NOT NULL,
	"held_units" bigint DEFAULT 0 NOT NULL,
	"settled_units" bigint DEFAULT 0 NOT NULL,
	"expired_units" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "mention_boost_credit_grants_period_key" UNIQUE("subscription_source_id","period_start"),
	CONSTRAINT "mention_boost_credit_grants_period" CHECK ("mention_boost_credit_grants"."period_end" > "mention_boost_credit_grants"."period_start"),
	CONSTRAINT "mention_boost_credit_grants_conserved" CHECK ("mention_boost_credit_grants"."usd_amount_minor_units" > 0 and "mention_boost_credit_grants"."total_units" > 0
        and "mention_boost_credit_grants"."available_units" >= 0 and "mention_boost_credit_grants"."held_units" >= 0
        and "mention_boost_credit_grants"."settled_units" >= 0 and "mention_boost_credit_grants"."expired_units" >= 0
        and "mention_boost_credit_grants"."total_units" = "mention_boost_credit_grants"."available_units" + "mention_boost_credit_grants"."held_units" + "mention_boost_credit_grants"."settled_units" + "mention_boost_credit_grants"."expired_units")
);
--> statement-breakpoint
CREATE TABLE "mention_boost_credit_receipts" (
	"id" text PRIMARY KEY NOT NULL,
	"payer_account_id" text NOT NULL,
	"checkout_key" text NOT NULL,
	"requested_period_id" text,
	"grant_id" text,
	"amount_minor_units" integer NOT NULL,
	"currency" text NOT NULL,
	"credit_minor_units" integer NOT NULL,
	"credit_units" bigint NOT NULL,
	"grant_usd_amount_minor_units" integer,
	"grant_equivalent_minor_units" integer,
	"state" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "mention_boost_credit_receipts_key" UNIQUE("payer_account_id","checkout_key"),
	CONSTRAINT "mention_boost_credit_receipts_currency" CHECK ("mention_boost_credit_receipts"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "mention_boost_credit_receipts_split" CHECK ("mention_boost_credit_receipts"."amount_minor_units" > 0 and "mention_boost_credit_receipts"."credit_minor_units" between 0 and "mention_boost_credit_receipts"."amount_minor_units"
        and "mention_boost_credit_receipts"."credit_units" >= 0 and ("mention_boost_credit_receipts"."credit_minor_units" = 0) = ("mention_boost_credit_receipts"."credit_units" = 0)
        and (("mention_boost_credit_receipts"."grant_id" is null and "mention_boost_credit_receipts"."credit_units" = 0 and "mention_boost_credit_receipts"."grant_usd_amount_minor_units" is null and "mention_boost_credit_receipts"."grant_equivalent_minor_units" is null)
          or ("mention_boost_credit_receipts"."grant_id" is not null and "mention_boost_credit_receipts"."grant_usd_amount_minor_units" is not null and "mention_boost_credit_receipts"."grant_usd_amount_minor_units" > 0
            and "mention_boost_credit_receipts"."grant_equivalent_minor_units" is not null and "mention_boost_credit_receipts"."grant_equivalent_minor_units" > 0))),
	CONSTRAINT "mention_boost_credit_receipts_state" CHECK ("mention_boost_credit_receipts"."state" in ('held', 'settled', 'released')
        and ("mention_boost_credit_receipts"."state" <> 'held' or ("mention_boost_credit_receipts"."credit_minor_units" > 0 and "mention_boost_credit_receipts"."credit_minor_units" < "mention_boost_credit_receipts"."amount_minor_units"))
        and ("mention_boost_credit_receipts"."state" <> 'released' or "mention_boost_credit_receipts"."credit_minor_units" > 0)
        and (("mention_boost_credit_receipts"."state" = 'held') = ("mention_boost_credit_receipts"."resolved_at" is null)))
);
--> statement-breakpoint
ALTER TABLE "mention_boost_credit_equivalents" ADD CONSTRAINT "mention_boost_credit_equivalents_grant_id_mention_boost_credit_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."mention_boost_credit_grants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention_boost_credit_events" ADD CONSTRAINT "mention_boost_credit_events_grant_id_mention_boost_credit_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."mention_boost_credit_grants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention_boost_credit_events" ADD CONSTRAINT "mention_boost_credit_events_receipt_id_mention_boost_credit_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."mention_boost_credit_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention_boost_credit_grants" ADD CONSTRAINT "mention_boost_credit_grants_organisation_id_users_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention_boost_credit_grants" ADD CONSTRAINT "mention_boost_credit_grants_subscription_source_id_access_subscription_sources_id_fk" FOREIGN KEY ("subscription_source_id") REFERENCES "public"."access_subscription_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention_boost_credit_grants" ADD CONSTRAINT "mention_boost_credit_grants_offer_fk" FOREIGN KEY ("offer_id","offer_version") REFERENCES "public"."access_offers"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention_boost_credit_receipts" ADD CONSTRAINT "mention_boost_credit_receipts_payer_account_id_users_id_fk" FOREIGN KEY ("payer_account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention_boost_credit_receipts" ADD CONSTRAINT "mention_boost_credit_receipts_grant_id_mention_boost_credit_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."mention_boost_credit_grants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mention_boost_credit_events_grant_idx" ON "mention_boost_credit_events" USING btree ("grant_id","occurred_at");--> statement-breakpoint
CREATE INDEX "mention_boost_credit_grants_org_idx" ON "mention_boost_credit_grants" USING btree ("organisation_id","period_end");--> statement-breakpoint
CREATE INDEX "mention_boost_credit_receipts_held_idx" ON "mention_boost_credit_receipts" USING btree ("payer_account_id") WHERE "mention_boost_credit_receipts"."state" = 'held';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mention_boost_credit_immutable_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Mention Boost credit history cannot be rewritten or deleted' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mention_boost_credit_grant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Mention Boost credit grants cannot be deleted' USING ERRCODE = '23514';
  END IF;
  -- Identity, USD amount, scale and period are fixed at issuance. Only balances move.
  IF (to_jsonb(NEW) - ARRAY['available_units','held_units','settled_units','expired_units'])
     IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['available_units','held_units','settled_units','expired_units'])
     OR NEW.settled_units < OLD.settled_units THEN
    RAISE EXCEPTION 'Mention Boost credit grant identity is immutable and settlement is monotone' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mention_boost_credit_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Mention Boost credit receipts cannot be deleted' USING ERRCODE = '23514';
  END IF;
  -- The frozen split never changes; a held receipt resolves once, to settled or released.
  IF OLD.state <> 'held'
     OR (to_jsonb(NEW) - ARRAY['state','resolved_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['state','resolved_at']) THEN
    RAISE EXCEPTION 'Mention Boost credit receipt split is frozen and resolves once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER mention_boost_credit_events_immutable BEFORE UPDATE OR DELETE ON mention_boost_credit_events FOR EACH ROW EXECUTE FUNCTION mention_boost_credit_immutable_history();
--> statement-breakpoint
CREATE TRIGGER mention_boost_credit_grants_guard BEFORE UPDATE OR DELETE ON mention_boost_credit_grants FOR EACH ROW EXECUTE FUNCTION mention_boost_credit_grant_guard();
--> statement-breakpoint
CREATE TRIGGER mention_boost_credit_receipts_guard BEFORE UPDATE OR DELETE ON mention_boost_credit_receipts FOR EACH ROW EXECUTE FUNCTION mention_boost_credit_receipt_guard();
--> statement-breakpoint
CREATE TRIGGER mention_boost_credit_equivalents_immutable BEFORE UPDATE OR DELETE ON mention_boost_credit_equivalents FOR EACH ROW EXECUTE FUNCTION mention_boost_credit_immutable_history();
