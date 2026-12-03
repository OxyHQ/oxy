-- oxy:deploy-phase=pre
--
-- The bytes each account stores, materialized (`storage_account_usage`).
--
-- On 2026-12-03 storage admission summed `files` and `file_variants` before and
-- after every metered write, under a per-account advisory lock. Its ownership
-- predicate (`owner_user_id = X or owner_application_id in (…)`) is served by no
-- index: an account with two files scanned all 7.5M rows. Dozens of those ran at
-- once and held the shared primary at full CPU.
--
-- Admission now reads one row. The triggers below keep it, in the writing
-- transaction, for EVERY path that changes what an account stores:
--
--  * `files` (insert, delete, and a change of owner, status, size, key or hash);
--  * `file_variants` (insert, delete, resize, rekey);
--  * `storage_byte_reservations` — a hold counts in `pending_bytes` while it is
--    open and no live row or rendition of its account stores it
--    (`counted`). A hold carries the sha256 of the file it is for, so it is
--    matched through the per-owner hash indexes `files` already has;
--  * `applications` (a change of owner or of the metered `third_party` type).
--
-- No backfill happens here: a row with `backfilled_at` NULL is reconciled from
-- the account's own indexed rows the first time it is locked
-- (`storage_usage_lock`), and `scripts/backfill-storage-usage.ts` reconciles
-- every existing account out of band. The only rows written here are the open
-- holds (tens).
--
-- PRE: additive. The image still serving neither reads nor writes the new table
-- and column; its writes are counted by the triggers.
--
-- LOCK ORDER every writer follows: content-hash lock, `files` row, usage row,
-- reservation row.
CREATE TABLE "storage_account_usage" (
	"account_id" text PRIMARY KEY NOT NULL,
	"file_bytes" bigint DEFAULT 0 NOT NULL,
	"pending_bytes" bigint DEFAULT 0 NOT NULL,
	"backfilled_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "storage_byte_reservations" ADD COLUMN "counted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "storage_byte_reservation_open_account_sha256_idx" ON "storage_byte_reservations" USING btree ("account_id","sha256") WHERE "storage_byte_reservations"."cleaned_at" is null;--> statement-breakpoint
CREATE FUNCTION "storage_usage_account"(p_owner_user text, p_owner_application text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(p_owner_user, (
    SELECT a.owner_account_id FROM applications a
     WHERE a.id = p_owner_application AND a.type = 'third_party'))
$$;--> statement-breakpoint
CREATE FUNCTION "storage_usage_variant_bytes"(p_file text) RETURNS bigint
LANGUAGE sql AS $$
  SELECT coalesce(sum(v.size), 0)::bigint FROM file_variants v WHERE v.file_id = p_file
$$;--> statement-breakpoint
-- Whether a live row or rendition of the account already stores a hold's object.
CREATE FUNCTION "storage_usage_stored"(p_account text, p_sha256 text, p_key text, p_size bigint) RETURNS boolean
LANGUAGE sql AS $$
  SELECT EXISTS (
    SELECT 1 FROM (
      SELECT f.id, f.storage_key, f.size FROM files f
       WHERE f.sha256 = p_sha256 AND f.owner_user_id = p_account
         AND f.status IN ('active', 'trash', 'blocked')
      UNION ALL
      SELECT f.id, f.storage_key, f.size FROM files f
       WHERE f.owner_application_id = ANY (ARRAY(
               SELECT a.id FROM applications a
                WHERE a.owner_account_id = p_account AND a.type = 'third_party'))
         AND f.sha256 = p_sha256 AND f.status IN ('active', 'trash', 'blocked')
    ) o
    WHERE (o.storage_key = p_key AND o.size = p_size)
       OR EXISTS (SELECT 1 FROM file_variants v
                   WHERE v.file_id = o.id AND v.key = p_key AND v.size = p_size))
$$;--> statement-breakpoint
CREATE FUNCTION "storage_usage_add"(p_account text, p_files bigint, p_pending bigint) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_account IS NULL OR (p_files = 0 AND p_pending = 0) THEN RETURN; END IF;
  INSERT INTO storage_account_usage AS u (account_id, file_bytes, pending_bytes)
  VALUES (p_account, p_files, p_pending)
  ON CONFLICT (account_id) DO UPDATE
    SET file_bytes = u.file_bytes + excluded.file_bytes,
        pending_bytes = u.pending_bytes + excluded.pending_bytes,
        updated_at = date_trunc('milliseconds', now());
END $$;--> statement-breakpoint
-- Re-decide `counted` for an account's open holds of one hash (all with NULL),
-- writing only the rows whose answer changed. The row trigger computes the value.
CREATE FUNCTION "storage_usage_resettle"(p_account text, p_sha256 text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_account IS NULL THEN RETURN; END IF;
  IF p_sha256 IS NULL THEN
    UPDATE storage_byte_reservations r SET counted = NOT r.counted
     WHERE r.account_id = p_account AND r.cleaned_at IS NULL
       AND r.counted = storage_usage_stored(r.account_id, r.sha256, r.object_key, r.size);
  ELSE
    UPDATE storage_byte_reservations r SET counted = NOT r.counted
     WHERE r.account_id = p_account AND r.cleaned_at IS NULL AND r.sha256 = p_sha256
       AND r.counted = storage_usage_stored(r.account_id, r.sha256, r.object_key, r.size);
  END IF;
END $$;--> statement-breakpoint
CREATE FUNCTION "storage_usage_reservation_state"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.counted := NEW.cleaned_at IS NULL
    AND NOT storage_usage_stored(NEW.account_id, NEW.sha256, NEW.object_key, NEW.size);
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE FUNCTION "storage_usage_reservation_apply"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  was bigint := 0;
  now_counted bigint := 0;
BEGIN
  IF TG_OP <> 'INSERT' THEN IF OLD.counted THEN was := OLD.size; END IF; END IF;
  IF TG_OP <> 'DELETE' THEN
    IF NEW.counted THEN now_counted := NEW.size; END IF;
    PERFORM storage_usage_add(NEW.account_id, 0, now_counted - was);
  ELSE
    PERFORM storage_usage_add(OLD.account_id, 0, -was);
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "storage_usage_reservation_state" BEFORE INSERT OR UPDATE ON "storage_byte_reservations"
FOR EACH ROW EXECUTE FUNCTION "storage_usage_reservation_state"();--> statement-breakpoint
CREATE TRIGGER "storage_usage_reservation_apply" AFTER INSERT OR UPDATE OR DELETE ON "storage_byte_reservations"
FOR EACH ROW EXECUTE FUNCTION "storage_usage_reservation_apply"();--> statement-breakpoint
-- A deleted row's bytes are subtracted BEFORE the delete, while its renditions
-- still exist; their cascade then finds no parent and subtracts nothing.
CREATE FUNCTION "storage_usage_file_leaving"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  account text;
BEGIN
  IF OLD.status IN ('active', 'trash', 'blocked') THEN
    account := storage_usage_account(OLD.owner_user_id, OLD.owner_application_id);
    IF account IS NOT NULL THEN
      PERFORM storage_usage_add(account, -(OLD.size + storage_usage_variant_bytes(OLD.id)), 0);
    END IF;
  END IF;
  RETURN OLD;
END $$;--> statement-breakpoint
CREATE FUNCTION "storage_usage_file_changed"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  old_account text;
  new_account text;
  variants bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.owner_user_id, OLD.owner_application_id, OLD.status, OLD.size, OLD.storage_key, OLD.sha256)
       IS NOT DISTINCT FROM
       (NEW.owner_user_id, NEW.owner_application_id, NEW.status, NEW.size, NEW.storage_key, NEW.sha256)
    THEN RETURN NULL; END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    IF OLD.status IN ('active', 'trash', 'blocked') THEN
      old_account := storage_usage_account(OLD.owner_user_id, OLD.owner_application_id);
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    PERFORM storage_usage_resettle(old_account, OLD.sha256);
    RETURN NULL;
  END IF;
  IF NEW.status IN ('active', 'trash', 'blocked') THEN
    new_account := storage_usage_account(NEW.owner_user_id, NEW.owner_application_id);
  END IF;
  IF old_account IS NULL AND new_account IS NULL THEN RETURN NULL; END IF;
  variants := storage_usage_variant_bytes(NEW.id);
  IF TG_OP = 'INSERT' THEN
    PERFORM storage_usage_add(new_account, NEW.size + variants, 0);
    PERFORM storage_usage_resettle(new_account, NEW.sha256);
    RETURN NULL;
  END IF;
  IF old_account IS NOT DISTINCT FROM new_account THEN
    PERFORM storage_usage_add(new_account, NEW.size - OLD.size, 0);
  ELSE
    IF old_account IS NOT NULL THEN
      PERFORM storage_usage_add(old_account, -(OLD.size + variants), 0);
    END IF;
    IF new_account IS NOT NULL THEN
      PERFORM storage_usage_add(new_account, NEW.size + variants, 0);
    END IF;
  END IF;
  PERFORM storage_usage_resettle(old_account, OLD.sha256);
  PERFORM storage_usage_resettle(new_account, NEW.sha256);
  RETURN NULL;
END $$;--> statement-breakpoint
-- A metered parent row is locked while its renditions' bytes are applied, so a
-- concurrent change of its status or owner cannot miss them.
CREATE FUNCTION "storage_usage_variant_apply"(p_file text, p_delta bigint) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  parent record;
  account text;
BEGIN
  SELECT f.owner_user_id, f.owner_application_id INTO parent FROM files f WHERE f.id = p_file;
  IF NOT FOUND THEN RETURN; END IF;
  IF storage_usage_account(parent.owner_user_id, parent.owner_application_id) IS NULL THEN RETURN; END IF;
  SELECT f.owner_user_id, f.owner_application_id, f.status, f.sha256 INTO parent
    FROM files f WHERE f.id = p_file FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF parent.status NOT IN ('active', 'trash', 'blocked') THEN RETURN; END IF;
  account := storage_usage_account(parent.owner_user_id, parent.owner_application_id);
  PERFORM storage_usage_add(account, p_delta, 0);
  PERFORM storage_usage_resettle(account, parent.sha256);
END $$;--> statement-breakpoint
CREATE FUNCTION "storage_usage_variant_changed"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM storage_usage_variant_apply(NEW.file_id, coalesce(NEW.size, 0));
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM storage_usage_variant_apply(OLD.file_id, -coalesce(OLD.size, 0));
  ELSIF OLD.file_id IS DISTINCT FROM NEW.file_id THEN
    PERFORM storage_usage_variant_apply(OLD.file_id, -coalesce(OLD.size, 0));
    PERFORM storage_usage_variant_apply(NEW.file_id, coalesce(NEW.size, 0));
  ELSIF (OLD.size, OLD.key) IS DISTINCT FROM (NEW.size, NEW.key) THEN
    PERFORM storage_usage_variant_apply(NEW.file_id, coalesce(NEW.size, 0) - coalesce(OLD.size, 0));
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION "storage_usage_application_changed"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  old_account text;
  new_account text;
  bytes bigint;
BEGIN
  IF OLD.type = 'third_party' THEN old_account := OLD.owner_account_id; END IF;
  IF NEW.type = 'third_party' THEN new_account := NEW.owner_account_id; END IF;
  IF old_account IS NOT DISTINCT FROM new_account THEN RETURN NULL; END IF;
  SELECT coalesce(sum(f.size + coalesce(v.bytes, 0)), 0) INTO bytes
    FROM files f
    LEFT JOIN LATERAL (SELECT sum(fv.size) AS bytes FROM file_variants fv WHERE fv.file_id = f.id) v ON true
   WHERE f.owner_application_id = NEW.id AND f.status IN ('active', 'trash', 'blocked');
  PERFORM storage_usage_add(old_account, -bytes, 0);
  PERFORM storage_usage_add(new_account, bytes, 0);
  PERFORM storage_usage_resettle(old_account, NULL);
  PERFORM storage_usage_resettle(new_account, NULL);
  RETURN NULL;
END $$;--> statement-breakpoint
-- Recompute one account from its own indexed rows, under its usage-row lock: a
-- writer either committed before the lock (and is summed) or applies its change
-- after this commits. Cost grows with the account, never with `files`.
CREATE FUNCTION "storage_usage_reconcile"(p_account text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO storage_account_usage (account_id) VALUES (p_account) ON CONFLICT (account_id) DO NOTHING;
  PERFORM 1 FROM storage_account_usage WHERE account_id = p_account FOR UPDATE;
  PERFORM storage_usage_resettle(p_account, NULL);
  UPDATE storage_account_usage u SET
    file_bytes = (
      SELECT coalesce(sum(o.size + coalesce(v.bytes, 0)), 0) FROM (
        SELECT f.id, f.size FROM files f
         WHERE f.owner_user_id = p_account AND f.status IN ('active', 'trash', 'blocked')
        UNION ALL
        -- The application ids first, as an array: a join could walk the whole
        -- application-owned index, this reads only these applications' rows.
        SELECT f.id, f.size FROM files f
         WHERE f.owner_application_id = ANY (ARRAY(
                 SELECT a.id FROM applications a
                  WHERE a.owner_account_id = p_account AND a.type = 'third_party'))
           AND f.status IN ('active', 'trash', 'blocked')
      ) o
      LEFT JOIN LATERAL (SELECT sum(fv.size) AS bytes FROM file_variants fv WHERE fv.file_id = o.id) v ON true),
    pending_bytes = (
      SELECT coalesce(sum(r.size), 0) FROM storage_byte_reservations r
       WHERE r.account_id = p_account AND r.cleaned_at IS NULL AND r.counted),
    backfilled_at = date_trunc('milliseconds', now()),
    updated_at = date_trunc('milliseconds', now())
  WHERE u.account_id = p_account;
END $$;--> statement-breakpoint
-- Lock an account's usage row for the rest of the transaction and answer what it
-- stores, reconciling a row that was never computed.
CREATE FUNCTION "storage_usage_lock"(p_account text) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  usage storage_account_usage%ROWTYPE;
BEGIN
  INSERT INTO storage_account_usage (account_id) VALUES (p_account) ON CONFLICT (account_id) DO NOTHING;
  SELECT * INTO usage FROM storage_account_usage WHERE account_id = p_account FOR UPDATE;
  IF usage.backfilled_at IS NULL THEN
    PERFORM storage_usage_reconcile(p_account);
    SELECT * INTO usage FROM storage_account_usage WHERE account_id = p_account;
  END IF;
  RETURN usage.file_bytes + usage.pending_bytes;
END $$;--> statement-breakpoint
CREATE TRIGGER "storage_usage_file_leaving" BEFORE DELETE ON "files"
FOR EACH ROW EXECUTE FUNCTION "storage_usage_file_leaving"();--> statement-breakpoint
CREATE TRIGGER "storage_usage_file_changed"
AFTER INSERT OR DELETE OR UPDATE OF "owner_user_id", "owner_application_id", "status", "size", "storage_key", "sha256" ON "files"
FOR EACH ROW EXECUTE FUNCTION "storage_usage_file_changed"();--> statement-breakpoint
CREATE TRIGGER "storage_usage_variant_changed"
AFTER INSERT OR DELETE OR UPDATE OF "file_id", "size", "key" ON "file_variants"
FOR EACH ROW EXECUTE FUNCTION "storage_usage_variant_changed"();--> statement-breakpoint
CREATE TRIGGER "storage_usage_application_changed" AFTER UPDATE OF "type", "owner_account_id" ON "applications"
FOR EACH ROW EXECUTE FUNCTION "storage_usage_application_changed"();--> statement-breakpoint
-- Count the holds that are already open.
UPDATE "storage_byte_reservations" SET "counted" = "counted" WHERE "cleaned_at" IS NULL;
