-- oxy:deploy-phase=pre
--
-- PRE: data only, no schema change, so the previous image is unaffected.
--
-- The central subscription seller application is shown to people as "Oxy", not
-- "Oxy Central Billing": Orbit lists one application per product, and the seller
-- of Oxy's own subscriptions is Oxy. Only the DISPLAY NAME changes. The id, its
-- AWS workload binding (`oxy-central-billing`), the Peable merchant, the runtime
-- configuration and every webhook endpoint name the application by id and are
-- untouched, so billing keeps working while this runs.
--
-- Idempotent: it matches the exact id AND the old name, so a second run (or a
-- database that never had the row) updates nothing. The seed pins the same id
-- and refuses to rename an id-pinned application, which is why the rename is a
-- migration and must land before the seed spec's new name is applied.
UPDATE "applications"
SET "name" = 'Oxy', "updated_at" = now()
WHERE "id" = 'e3d486b7-e529-4ba5-bf2f-63a20c6b948a'
  AND "name" = 'Oxy Central Billing';
