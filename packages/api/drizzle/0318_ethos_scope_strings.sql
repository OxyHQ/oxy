-- oxy:deploy-phase=post
-- Stored `reputation:*` scopes take their `ethos:*` names, in place and once
-- each: a row holding both spellings keeps one. The authority is unchanged, and
-- the former strings stay admitted and accepted as aliases.
--
-- POST: only an image that knows `ethos:*` may be serving.
--
-- The durable grants only. Authorization codes, sessions and MCP tokens held no
-- such scope when this was written; they expire, and an alias is honoured.
UPDATE "applications" AS target
SET "scopes" = (
  SELECT array_agg(renamed.scope ORDER BY renamed.position)
  FROM (
    SELECT CASE held.scope
             WHEN 'reputation:write' THEN 'ethos:write'
             WHEN 'reputation:lease:write' THEN 'ethos:lease:write'
             WHEN 'reputation:moderation:apply' THEN 'ethos:moderation:apply'
             WHEN 'reputation:binding:register' THEN 'ethos:binding:register'
             ELSE held.scope
           END AS scope,
           min(held.position) AS position
    FROM unnest(target."scopes") WITH ORDINALITY AS held(scope, position)
    GROUP BY 1
  ) AS renamed
)
WHERE target."scopes" && array['reputation:write', 'reputation:lease:write', 'reputation:moderation:apply', 'reputation:binding:register'];
--> statement-breakpoint
UPDATE "application_credentials" AS target
SET "scopes" = (
  SELECT array_agg(renamed.scope ORDER BY renamed.position)
  FROM (
    SELECT CASE held.scope
             WHEN 'reputation:write' THEN 'ethos:write'
             WHEN 'reputation:lease:write' THEN 'ethos:lease:write'
             WHEN 'reputation:moderation:apply' THEN 'ethos:moderation:apply'
             WHEN 'reputation:binding:register' THEN 'ethos:binding:register'
             ELSE held.scope
           END AS scope,
           min(held.position) AS position
    FROM unnest(target."scopes") WITH ORDINALITY AS held(scope, position)
    GROUP BY 1
  ) AS renamed
)
WHERE target."scopes" && array['reputation:write', 'reputation:lease:write', 'reputation:moderation:apply', 'reputation:binding:register'];
--> statement-breakpoint
UPDATE "app_grants" AS target
SET "scopes" = (
  SELECT array_agg(renamed.scope ORDER BY renamed.position)
  FROM (
    SELECT CASE held.scope
             WHEN 'reputation:write' THEN 'ethos:write'
             WHEN 'reputation:lease:write' THEN 'ethos:lease:write'
             WHEN 'reputation:moderation:apply' THEN 'ethos:moderation:apply'
             WHEN 'reputation:binding:register' THEN 'ethos:binding:register'
             ELSE held.scope
           END AS scope,
           min(held.position) AS position
    FROM unnest(target."scopes") WITH ORDINALITY AS held(scope, position)
    GROUP BY 1
  ) AS renamed
)
WHERE target."scopes" && array['reputation:write', 'reputation:lease:write', 'reputation:moderation:apply', 'reputation:binding:register'];
