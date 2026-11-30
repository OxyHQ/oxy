-- oxy:deploy-phase=pre
--
-- The tables people search reads folded text from (src/db/schema/peopleSearch.ts):
-- one document per account, one per saved place, and the backfill's state.
--
-- PRE: purely additive. No image reads or writes them yet; 0268 adds the
-- triggers that fill them.
--
-- ## LOCKS
--
-- Every index here is on a table this file creates, empty, so each builds at
-- once and none is ever built over a large table. The foreign keys take SHARE ROW
-- EXCLUSIVE on users and user_locations until this migration commits, an
-- instant: nothing else here is slow. Under the migrator's lock_timeout.
CREATE TABLE "people_search_backfills" (
	"fold_version" smallint PRIMARY KEY NOT NULL,
	"stage" text DEFAULT 'accounts' NOT NULL,
	"cursor" text,
	"passes" integer DEFAULT 0 NOT NULL,
	"pass_writes" bigint DEFAULT 0 NOT NULL,
	"total_writes" bigint DEFAULT 0 NOT NULL,
	"next_batch_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "people_search_backfills_stage_check" CHECK ("people_search_backfills"."stage" in ('accounts', 'places'))
);
--> statement-breakpoint
CREATE TABLE "people_search_documents" (
	"user_id" text PRIMARY KEY NOT NULL,
	"fold_version" smallint NOT NULL,
	"username" text,
	"name_first" text,
	"name_last" text,
	"name_display" text,
	"search_text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "people_search_places" (
	"location_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"fold_version" smallint NOT NULL,
	"search_text" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "people_search_documents" ADD CONSTRAINT "people_search_documents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people_search_places" ADD CONSTRAINT "people_search_places_location_id_user_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."user_locations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people_search_places" ADD CONSTRAINT "people_search_places_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "people_search_documents_search_text_trgm_idx" ON "people_search_documents" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "people_search_documents_username_prefix_idx" ON "people_search_documents" USING btree ("username" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "people_search_documents_name_first_prefix_idx" ON "people_search_documents" USING btree ("name_first" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "people_search_documents_name_last_prefix_idx" ON "people_search_documents" USING btree ("name_last" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "people_search_documents_name_display_prefix_idx" ON "people_search_documents" USING btree ("name_display" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "people_search_places_search_text_trgm_idx" ON "people_search_places" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "people_search_places_user_id_idx" ON "people_search_places" USING btree ("user_id");
