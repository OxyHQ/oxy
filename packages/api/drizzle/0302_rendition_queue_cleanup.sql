-- oxy:deploy-phase=post
--
-- After the BullMQ scheduler is gone (the worker and the API run the new image).
--
--  1. Claims it took for jobs in Redis, up to 30 minutes long, are handed back:
--     nothing will ever run those jobs.
--  2. Requests already waiting that need an encoder are marked `heavy` and, as
--     every video or audio a person or an application adds now is, `fresh`:
--     films imported into Mention waited in `bulk` behind 1.6M images. (A light
--     slot would reclassify them when it reached them; this is so they start now.)
--  3. The index only that scheduler's lease check read goes.
--
-- The UPDATEs come first: DROP INDEX takes an ACCESS EXCLUSIVE lock and the
-- transaction then holds it only for the drop.
--
-- oxy:lock-review=row locks on the claimed and the video/audio rows only (hundreds), then a catalogue-only index drop at the end of the transaction
UPDATE "file_rendition_requests" SET "enqueued_until" = NULL
WHERE "enqueued_until" > now() + interval '5 minutes';--> statement-breakpoint
UPDATE "file_rendition_requests" AS r SET "heavy" = true, "lane" = 'fresh'
FROM "files" AS f
WHERE f."id" = r."file_id"
  AND f."status" = 'active'
  AND (
    f."mime" LIKE 'audio/%'
    OR (
      f."mime" LIKE 'video/%'
      AND f."purpose" <> 'federation-media-cache'
      AND coalesce(f."metadata"->>'source', '') <> 'federation'
    )
  );--> statement-breakpoint
DROP INDEX "file_rendition_requests_lane_enqueued_until_idx";
