-- oxy:deploy-phase=pre
--
-- The CDN URLs a deleted object's edge copy is still owed a purge for
-- (accountStorageDeletion.worker.ts). A new table nothing reads yet: the image
-- still serving never names it, and the worker that writes it ships in the same
-- release.
--
-- ## LOCKS
--
-- The foreign key to `storage_object_deletions` takes a brief SHARE ROW
-- EXCLUSIVE lock on that ledger while it is added to an empty table; the
-- ledger's own writers (deletes, the worker's claim) wait milliseconds.
--
-- oxy:lock-review=foreign key added to a new empty table; the referenced ledger is held for a catalogue change only
CREATE TABLE "storage_object_deletion_purges" (
	"deletion_id" text NOT NULL,
	"url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "storage_object_deletion_purges_deletion_id_url_pk" PRIMARY KEY("deletion_id","url")
);
--> statement-breakpoint
ALTER TABLE "storage_object_deletion_purges" ADD CONSTRAINT "storage_object_deletion_purges_deletion_id_storage_object_deletions_id_fk" FOREIGN KEY ("deletion_id") REFERENCES "public"."storage_object_deletions"("id") ON DELETE cascade ON UPDATE no action;