-- oxy:deploy-phase=pre
-- `account_events` learns the `profile.updated` event (OxyHQ/oxy#2602): the type
-- CHECK is widened to a strict superset and a nullable `fields` column names the
-- profile fields an event reports (NULL for `account.deleted`).
--
-- `pre`: the CHECK only gains a value and the column is nullable, so every row and
-- every write of the image still serving stays valid. `account_events` is a small
-- table swept after 30 days (`db/expiry.ts`) and is not hot, so nothing here
-- queues a reader. Nothing records a `profile.updated` event until the new image
-- serves the routes that do.
ALTER TABLE "account_events" DROP CONSTRAINT "account_events_type_check";--> statement-breakpoint
ALTER TABLE "account_events" ADD COLUMN "fields" text[];--> statement-breakpoint
ALTER TABLE "account_events" ADD CONSTRAINT "account_events_type_check" CHECK ("account_events"."type" in ('account.deleted', 'profile.updated'));