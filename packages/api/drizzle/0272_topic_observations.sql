-- oxy:deploy-phase=pre
--
-- PRE: three new tables and one index, all additive; the previous image ignores them.
-- What the shared topic catalogue learns from content (ADR 0060): counters that
-- products report into, and the derived top-K relations a batch rebuilds from them.
-- The GIN index on `topics.aliases` is a plain CREATE INDEX: `topics` holds
-- thousands of rows, so the write lock it takes is milliseconds.

CREATE TABLE "topic_pair_counts" (
	"topic_a" text NOT NULL,
	"topic_b" text NOT NULL,
	"source" text NOT NULL,
	"items" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "topic_pair_counts_pkey" PRIMARY KEY("topic_a","topic_b","source"),
	CONSTRAINT "topic_pair_counts_order_check" CHECK ("topic_pair_counts"."topic_a" < "topic_pair_counts"."topic_b"),
	CONSTRAINT "topic_pair_counts_items_check" CHECK ("topic_pair_counts"."items" >= 1),
	CONSTRAINT "topic_pair_counts_source_check" CHECK (char_length("topic_pair_counts"."source") between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "topic_relations" (
	"topic_id" text NOT NULL,
	"related_topic_id" text NOT NULL,
	"score" double precision NOT NULL,
	"cooccurrence" integer NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "topic_relations_pkey" PRIMARY KEY("topic_id","related_topic_id"),
	CONSTRAINT "topic_relations_not_self_check" CHECK ("topic_relations"."topic_id" <> "topic_relations"."related_topic_id"),
	CONSTRAINT "topic_relations_score_check" CHECK ("topic_relations"."score" > 0 and "topic_relations"."score" <= 1),
	CONSTRAINT "topic_relations_cooccurrence_check" CHECK ("topic_relations"."cooccurrence" >= 1)
);
--> statement-breakpoint
CREATE TABLE "topic_volumes" (
	"topic_id" text NOT NULL,
	"source" text NOT NULL,
	"items" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "topic_volumes_pkey" PRIMARY KEY("topic_id","source"),
	CONSTRAINT "topic_volumes_items_check" CHECK ("topic_volumes"."items" >= 0),
	CONSTRAINT "topic_volumes_source_check" CHECK (char_length("topic_volumes"."source") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "topic_pair_counts" ADD CONSTRAINT "topic_pair_counts_topic_a_topics_id_fk" FOREIGN KEY ("topic_a") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_pair_counts" ADD CONSTRAINT "topic_pair_counts_topic_b_topics_id_fk" FOREIGN KEY ("topic_b") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_relations" ADD CONSTRAINT "topic_relations_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_relations" ADD CONSTRAINT "topic_relations_related_topic_id_topics_id_fk" FOREIGN KEY ("related_topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_volumes" ADD CONSTRAINT "topic_volumes_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "topic_pair_counts_topic_b_idx" ON "topic_pair_counts" USING btree ("topic_b");--> statement-breakpoint
CREATE INDEX "topic_relations_topic_score_idx" ON "topic_relations" USING btree ("topic_id","score" desc);--> statement-breakpoint
CREATE INDEX "topic_relations_related_topic_idx" ON "topic_relations" USING btree ("related_topic_id");--> statement-breakpoint
CREATE INDEX "topics_aliases_idx" ON "topics" USING gin ("aliases");