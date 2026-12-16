/**
 * `atproto_identities` — the Bluesky identity of an Oxy account published by
 * Mention (Mention docs/bluesky-native.md): its `did:plc`, its handle, and the
 * rotation key Oxy holds for it.
 *
 * The rotation key is `rotationKeys[0]` of the DID, ahead of the PDS's own key,
 * so Oxy can recover the identity (re-point it at a new signing key or PDS, undo
 * a PDS-signed operation within PLC's 72 hours, tombstone it) whatever happens
 * to the PDS. Only its public `did:key` is stored in the clear; the private key
 * is sealed under `ATPROTO_KEY_ENCRYPTION_KEY` (`utils/atprotoKeyBox.ts`).
 *
 * The row is created when Mention first asks for the key, before the DID exists;
 * `did` and `handle` are filled in when Mention registers the created account
 * and Oxy has checked the PLC document. A DID belongs to one account.
 */

import { pgTable, text, uniqueIndex } from '@oxy.so/db/drizzle/pg-core';
import { createdAt, updatedAt } from '@oxy.so/db';
import { users } from './users';

export const atprotoIdentities = pgTable(
  'atproto_identities',
  {
    /** `CASCADE`: the identity is the account's; nothing outlives it here. */
    userId: text()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The account's `did:plc`, null until Mention registers it. */
    did: text(),
    /** `<label>.mention.earth`, as registered with the DID. */
    handle: text(),
    /** The rotation public key as a `did:key` (secp256k1). */
    rotationKey: text().notNull(),
    /** The rotation private key, sealed (`utils/atprotoKeyBox.ts`). Never returned. */
    rotationKeySealed: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('atproto_identities_did_key').on(t.did)],
);
