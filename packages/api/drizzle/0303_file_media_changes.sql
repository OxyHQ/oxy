-- oxy:deploy-phase=pre
--
-- A new, empty table and its index: nothing existing is rewritten or altered.
CREATE TABLE "file_media_changes" (
	"file_id" text PRIMARY KEY NOT NULL,
	"changed_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file_media_changes" ADD CONSTRAINT "file_media_changes_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_media_changes_changed_at_file_id_idx" ON "file_media_changes" USING btree ("changed_at","file_id");