-- oxy:deploy-phase=pre
-- Reputation is now Ethos: `users.ethos_rank_weight` and `users.ethos_tier`,
-- mirrored with the former columns by a trigger in both directions.
--
-- PRE: the image still serving writes `reputation_*`; the arriving one writes
-- `ethos_*`. Whichever column a statement changes, the other follows, so both
-- images read the current value, and rolling back loses nothing. The former
-- columns are dropped by the contract migration.
--
-- The CHECK is NOT VALID here and validated after the copy. The indexes on the
-- new columns are built CONCURRENTLY out of band before the contract release
-- declares them (MIGRATION-CONTRACT.md).
--
-- ## LOCKS
--
-- ACCESS EXCLUSIVE on users for catalogue work only: a column with a constant
-- default rewrites nothing. Nothing slow shares this file.
ALTER TABLE "users" ADD COLUMN "ethos_rank_weight" double precision DEFAULT 0.1 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "ethos_tier" text DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_ethos_tier_check" CHECK ("users"."ethos_tier" in ('restricted', 'new', 'trusted', 'high_trust', 'verified')) NOT VALID;--> statement-breakpoint
CREATE FUNCTION users_ethos_mirror() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- An insert names one spelling; the other holds its default.
    IF NEW.ethos_tier = 'new' THEN
      NEW.ethos_tier := NEW.reputation_tier;
    ELSE
      NEW.reputation_tier := NEW.ethos_tier;
    END IF;
    IF NEW.ethos_rank_weight = 0.1 THEN
      NEW.ethos_rank_weight := NEW.reputation_rank_weight;
    ELSE
      NEW.reputation_rank_weight := NEW.ethos_rank_weight;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.ethos_tier IS DISTINCT FROM OLD.ethos_tier THEN
    NEW.reputation_tier := NEW.ethos_tier;
  ELSIF NEW.reputation_tier IS DISTINCT FROM OLD.reputation_tier THEN
    NEW.ethos_tier := NEW.reputation_tier;
  END IF;
  IF NEW.ethos_rank_weight IS DISTINCT FROM OLD.ethos_rank_weight THEN
    NEW.reputation_rank_weight := NEW.ethos_rank_weight;
  ELSIF NEW.reputation_rank_weight IS DISTINCT FROM OLD.reputation_rank_weight THEN
    NEW.ethos_rank_weight := NEW.reputation_rank_weight;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER users_ethos_mirror
BEFORE INSERT OR UPDATE OF reputation_tier, reputation_rank_weight, ethos_tier, ethos_rank_weight ON users
FOR EACH ROW EXECUTE FUNCTION users_ethos_mirror();
