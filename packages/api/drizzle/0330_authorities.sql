-- oxy:deploy-phase=pre
-- The public authorities that may send DSA art. 9/10 orders (docs/moderation/legal-flows-design.md §2.1).
-- Seeded at boot from config/authoritySeed.ts by an idempotent upsert.
CREATE TABLE "authorities" (
	"id" text PRIMARY KEY NOT NULL,
	"country" text NOT NULL,
	"name" text NOT NULL,
	"english_name" text NOT NULL,
	"contact_url" text NOT NULL,
	"website_domain" text NOT NULL,
	"allowed_email_domains" text[] NOT NULL,
	"kind" text NOT NULL,
	"order_kinds" text[] NOT NULL,
	"status" text DEFAULT 'registered' NOT NULL,
	"source_url" text,
	"source_fetched_at" timestamp with time zone,
	"callback_confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "authorities_country_check" CHECK ("authorities"."country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "authorities_kind_check" CHECK ("authorities"."kind" in ('court', 'administrative', 'dsc')),
	CONSTRAINT "authorities_status_check" CHECK ("authorities"."status" in ('registered')),
	CONSTRAINT "authorities_domains_check" CHECK (cardinality("authorities"."allowed_email_domains") >= 1 and array_to_string("authorities"."allowed_email_domains", ',') = lower(array_to_string("authorities"."allowed_email_domains", ','))),
	CONSTRAINT "authorities_order_kinds_check" CHECK ("authorities"."order_kinds" <@ array['illegal_content', 'information']::text[])
);
--> statement-breakpoint
CREATE INDEX "authorities_country_idx" ON "authorities" USING btree ("country");