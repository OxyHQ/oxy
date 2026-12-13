-- oxy:deploy-phase=pre
--
-- `file_rendition_requests` becomes the queue workers claim from directly
-- (services/renditionRequests.ts): `heavy` gives encodes their own worker
-- slots, `attempts` bounds retries.
--
-- PRE, purely additive: the image still serving never names the columns and
-- inserts rows that take their defaults.
--
-- ## LOCKS
--
-- Two ADD COLUMNs with constant defaults (no rewrite) and a partial index that
-- holds no row yet (one pass over ~1.6M rows, seconds). Writes of rendition
-- requests wait for that long; reads and uploads' other writes continue.
--
-- oxy:lock-review=constant-default columns need no rewrite; the partial index is empty and takes one short scan of a queue table only uploads write
ALTER TABLE "file_rendition_requests" ADD COLUMN "heavy" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "file_rendition_requests" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "file_rendition_requests_heavy_idx" ON "file_rendition_requests" USING btree ("lane","requested_at","file_id") WHERE "file_rendition_requests"."heavy";
