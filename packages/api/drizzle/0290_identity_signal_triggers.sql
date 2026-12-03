-- oxy:deploy-phase=pre
--
-- The functions and triggers that mark identity_signal_outbox when a fact an
-- identity signal is derived from changes.
--
-- HAND-WRITTEN (drizzle-kit generate --custom): drizzle-kit cannot emit a
-- function or a trigger. The authoritative text is
-- IDENTITY_SIGNAL_FUNCTION_DDL and IDENTITY_SIGNAL_TRIGGER_DDL in
-- src/db/schema/identitySignalTriggers.ts, which also explains the design; its
-- test fails if this file stops carrying that text verbatim.
--
-- PRE: the image still serving needs no code for this. From here on its writes
-- are marked like every other write and wait for the image that sends them.
-- Nothing that already exists is marked: that is the backfill's job.
--
-- ## LOCKS
--
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on users, postal_addresses,
-- user_locations, user_linked_accounts and credit_pack_checkout_intents: reads
-- continue, writes wait until this migration commits. Catalogue changes only, so
-- an instant, under the migrator's lock_timeout.
CREATE FUNCTION identity_signals_mark_v1(account text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE identity_signal_outbox
     SET version = version + 1,
         due_at = date_trunc('milliseconds', now()),
         attempts = 0,
         updated_at = date_trunc('milliseconds', now())
   WHERE user_id = account
     AND EXISTS (SELECT 1 FROM users WHERE id = account);
  IF NOT FOUND THEN
    INSERT INTO identity_signal_outbox (user_id, due_at)
    SELECT id, date_trunc('milliseconds', now())
      FROM users
     WHERE id = account AND type = 'local' AND kind = 'personal'
    ON CONFLICT (user_id) DO UPDATE
      SET version = identity_signal_outbox.version + 1,
          due_at = excluded.due_at,
          attempts = 0,
          updated_at = excluded.due_at;
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION identity_signals_user_changed_v1() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM identity_signals_mark_v1(NEW.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION identity_signals_owned_row_changed_v1() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM identity_signals_mark_v1(OLD.user_id);
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id) THEN
    PERFORM identity_signals_mark_v1(NEW.user_id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION identity_signals_checkout_changed_v1() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM identity_signals_mark_v1(NEW.account_id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER identity_signals_users_update
AFTER UPDATE OF date_of_birth, kind, type, account_status ON users
FOR EACH ROW
WHEN (OLD.date_of_birth IS DISTINCT FROM NEW.date_of_birth
  OR OLD.kind IS DISTINCT FROM NEW.kind
  OR OLD.type IS DISTINCT FROM NEW.type
  OR OLD.account_status IS DISTINCT FROM NEW.account_status)
EXECUTE FUNCTION identity_signals_user_changed_v1();
--> statement-breakpoint
CREATE TRIGGER identity_signals_postal_addresses_write
AFTER INSERT OR DELETE ON postal_addresses
FOR EACH ROW EXECUTE FUNCTION identity_signals_owned_row_changed_v1();
--> statement-breakpoint
CREATE TRIGGER identity_signals_postal_addresses_update
AFTER UPDATE OF user_id, country, is_default ON postal_addresses
FOR EACH ROW
WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id
  OR OLD.country IS DISTINCT FROM NEW.country
  OR OLD.is_default IS DISTINCT FROM NEW.is_default)
EXECUTE FUNCTION identity_signals_owned_row_changed_v1();
--> statement-breakpoint
CREATE TRIGGER identity_signals_user_locations_write
AFTER INSERT OR DELETE ON user_locations
FOR EACH ROW EXECUTE FUNCTION identity_signals_owned_row_changed_v1();
--> statement-breakpoint
CREATE TRIGGER identity_signals_user_locations_update
AFTER UPDATE OF user_id, type, country, country_code ON user_locations
FOR EACH ROW
WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id
  OR OLD.type IS DISTINCT FROM NEW.type
  OR OLD.country IS DISTINCT FROM NEW.country
  OR OLD.country_code IS DISTINCT FROM NEW.country_code)
EXECUTE FUNCTION identity_signals_owned_row_changed_v1();
--> statement-breakpoint
CREATE TRIGGER identity_signals_linked_accounts_write
AFTER INSERT OR DELETE ON user_linked_accounts
FOR EACH ROW EXECUTE FUNCTION identity_signals_owned_row_changed_v1();
--> statement-breakpoint
CREATE TRIGGER identity_signals_linked_accounts_update
AFTER UPDATE OF user_id, account_key, actor_uri, revoked_at ON user_linked_accounts
FOR EACH ROW
WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id
  OR OLD.account_key IS DISTINCT FROM NEW.account_key
  OR OLD.actor_uri IS DISTINCT FROM NEW.actor_uri
  OR OLD.revoked_at IS DISTINCT FROM NEW.revoked_at)
EXECUTE FUNCTION identity_signals_owned_row_changed_v1();
--> statement-breakpoint
CREATE TRIGGER identity_signals_credit_checkout_insert
AFTER INSERT ON credit_pack_checkout_intents
FOR EACH ROW EXECUTE FUNCTION identity_signals_checkout_changed_v1();
--> statement-breakpoint
CREATE TRIGGER identity_signals_credit_checkout_update
AFTER UPDATE OF state, declared_country ON credit_pack_checkout_intents
FOR EACH ROW
WHEN (OLD.state IS DISTINCT FROM NEW.state
  OR OLD.declared_country IS DISTINCT FROM NEW.declared_country)
EXECUTE FUNCTION identity_signals_checkout_changed_v1();
