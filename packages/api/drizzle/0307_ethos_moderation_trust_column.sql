-- oxy:deploy-phase=pre
-- Reputation is now Ethos: `application_moderation_trust.global_ethos_effects_allowed`,
-- mirrored with `global_reputation_effects_allowed` while the former image serves,
-- and seeded from it. The former column is dropped by the contract migration.
--
-- The gate only ever moves toward the value a statement names; a row nobody
-- granted stays false in both columns.
ALTER TABLE "application_moderation_trust" ADD COLUMN "global_ethos_effects_allowed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE FUNCTION application_moderation_trust_ethos_mirror() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.global_ethos_effects_allowed THEN
      NEW.global_reputation_effects_allowed := true;
    ELSE
      NEW.global_ethos_effects_allowed := NEW.global_reputation_effects_allowed;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.global_ethos_effects_allowed IS DISTINCT FROM OLD.global_ethos_effects_allowed THEN
    NEW.global_reputation_effects_allowed := NEW.global_ethos_effects_allowed;
  ELSIF NEW.global_reputation_effects_allowed IS DISTINCT FROM OLD.global_reputation_effects_allowed THEN
    NEW.global_ethos_effects_allowed := NEW.global_reputation_effects_allowed;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER application_moderation_trust_ethos_mirror
BEFORE INSERT OR UPDATE ON application_moderation_trust
FOR EACH ROW EXECUTE FUNCTION application_moderation_trust_ethos_mirror();--> statement-breakpoint
UPDATE "application_moderation_trust"
SET "global_ethos_effects_allowed" = "global_reputation_effects_allowed"
WHERE "global_ethos_effects_allowed" IS DISTINCT FROM "global_reputation_effects_allowed";
