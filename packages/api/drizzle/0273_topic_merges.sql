-- oxy:deploy-phase=pre
-- oxy:lock-review=topics holds a few thousand rows, so validating the new self-referencing foreign key and CHECK in place is milliseconds under a brief lock; a NOT VALID plus VALIDATE pair would be two migrations for no measurable gain
--
-- PRE: one new table and one NULLABLE column with its constraints; the previous
-- image never names the column, so it is unaffected. `topics` holds thousands of
-- rows, so validating the two constraints on it is milliseconds.
--
-- The automatic merge model (ADR 0060): `topics.merged_into_id` is the pointer a
-- merge sets and a revert clears; `topic_merges` is the ledger of every decision,
-- with its evidence, kept after it is undone.

CREATE TABLE "topic_merges" (
	"id" text PRIMARY KEY NOT NULL,
	"topic_id" text NOT NULL,
	"into_topic_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"score" double precision NOT NULL,
	"evidence" jsonb NOT NULL,
	"merged_at" timestamp with time zone NOT NULL,
	"reverted_at" timestamp with time zone,
	"revert_reason" text,
	"last_score" double precision,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "topic_merges_status_check" CHECK ("topic_merges"."status" in ('active', 'reverted')),
	CONSTRAINT "topic_merges_revert_reason_check" CHECK ("topic_merges"."revert_reason" is null or "topic_merges"."revert_reason" in ('evidence-dropped', 'ambiguous', 'too-little-evidence')),
	CONSTRAINT "topic_merges_reverted_consistent_check" CHECK (("topic_merges"."status" = 'active' and "topic_merges"."reverted_at" is null and "topic_merges"."revert_reason" is null) or ("topic_merges"."status" = 'reverted' and "topic_merges"."reverted_at" is not null)),
	CONSTRAINT "topic_merges_not_self_check" CHECK ("topic_merges"."topic_id" <> "topic_merges"."into_topic_id"),
	CONSTRAINT "topic_merges_score_check" CHECK ("topic_merges"."score" >= 0 and "topic_merges"."score" <= 1)
);
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "merged_into_id" text;--> statement-breakpoint
ALTER TABLE "topic_merges" ADD CONSTRAINT "topic_merges_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_merges" ADD CONSTRAINT "topic_merges_into_topic_id_topics_id_fk" FOREIGN KEY ("into_topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "topic_merges_one_active_idx" ON "topic_merges" USING btree ("topic_id") WHERE "topic_merges"."status" = 'active';--> statement-breakpoint
CREATE INDEX "topic_merges_into_topic_idx" ON "topic_merges" USING btree ("into_topic_id");--> statement-breakpoint
CREATE INDEX "topic_merges_reverted_idx" ON "topic_merges" USING btree ("reverted_at") WHERE "topic_merges"."status" = 'reverted';--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topics_merged_into_id_topics_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."topics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "topics_merged_into_idx" ON "topics" USING btree ("merged_into_id") WHERE "topics"."merged_into_id" is not null;--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topics_merged_into_not_self_check" CHECK ("topics"."merged_into_id" <> "topics"."id");