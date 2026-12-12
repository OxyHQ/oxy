-- oxy:deploy-phase=pre
-- Seed `app_profile_surfaces` (OxyHQ/oxy#2602): which applications hold a profile
-- of their own, and which fields of it the person may override.
--
--   Mention  display name, avatar, bio, links
--   Allo     bio
--
-- Every other application has NO row: nothing to override, the Oxy default always.
-- The legal name is not a surface field for anyone.
--
-- Safe where the application rows do not exist (a fresh database, a staging copy):
-- the SELECT yields nothing and the migration is a no-op. `ensureAppProfileSurfaces`
-- (run by the application seed) writes the same rows once such an application is
-- seeded, so the registry never depends on migration order. Idempotent: an existing
-- row, possibly adjusted by staff, is left alone.
--
-- The ids are the exact production identities pinned in
-- `src/scripts/seedOxyApplicationsSpecs.ts` (MENTION_APPLICATION_ID, ALLO_APPLICATION_ID);
-- `appProfileSurfaces.test.ts` fails if this file and that registry ever disagree.
INSERT INTO "app_profile_surfaces"
  ("application_id", "supports_display_name", "supports_avatar", "supports_bio", "supports_links")
SELECT "applications"."id", "seed"."supports_display_name", "seed"."supports_avatar", "seed"."supports_bio", "seed"."supports_links"
FROM (VALUES
  ('6a2f851751b784a86fd0e916', true, true, true, true),
  ('6a2f851751b784a86fd0e92b', false, false, true, false)
) AS "seed"("application_id", "supports_display_name", "supports_avatar", "supports_bio", "supports_links")
JOIN "applications" ON "applications"."id" = "seed"."application_id"
ON CONFLICT ("application_id") DO NOTHING;
