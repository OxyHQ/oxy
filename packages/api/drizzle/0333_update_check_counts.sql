-- oxy:deploy-phase=pre
-- Oxy Updates counts its manifest checks per (application, runtime version, update the device runs, day): a counter, never a
-- log, with no device key, IP or user (`update_check_counts.ts`). PRE: the image that counts writes here. A new, empty table, so
-- its foreign key to `applications` validates at once.
CREATE TABLE "update_check_counts" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"runtime_version" text NOT NULL,
	"update_id" text NOT NULL,
	"day" date NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "update_check_counts_key" UNIQUE("application_id","runtime_version","update_id","day"),
	CONSTRAINT "update_check_counts_count_check" CHECK ("update_check_counts"."count" >= 1)
);
--> statement-breakpoint
ALTER TABLE "update_check_counts" ADD CONSTRAINT "update_check_counts_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "update_check_counts_last_at_idx" ON "update_check_counts" USING btree ("last_at");