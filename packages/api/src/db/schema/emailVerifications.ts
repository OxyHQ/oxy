/**
 * `email_verifications` — a code sent to an account's email, and the one-use
 * ticket a sign-up code's confirmation mints (ADR 0030).
 *
 * One row per code sent: a new account proving its email (`signup`), signing
 * in with it (`signin`, see `emailSignInRequests.ts`), a signed-in person
 * proving it is them before a sensitive step (`reauth`), or a signed-in
 * account proving the new address it moves to (`email_change`). A row that names no
 * account where one was asked for (a sign-in for an unknown identifier, a
 * sign-up for a taken address) is a decoy: its code was never sent, so it can
 * never be confirmed, and the caller cannot tell it from a real one.
 *
 * Nothing here is readable as a secret or as an address: the email is stored
 * only as `hashEmail`'s digest (the canonicalization of `users.hashed_email`),
 * the code as an HMAC under the server salt, and the ticket as its SHA-256.
 *
 * `expires_at` is the row's CURRENT deadline: the code's until it is
 * confirmed, then the ticket's. Every read filters it itself; the sweep in
 * `db/expiry.ts` only reclaims storage, an hour late, so the per-email rate
 * limit (which counts this table's rows) keeps seeing an hour of sends.
 */

import { sql } from '@oxy.so/db/drizzle';
import { check, index, integer, pgTable, text, unique } from '@oxy.so/db/drizzle/pg-core';
import { EMAIL_VERIFICATION_PURPOSES, REAUTH_ACTIONS } from '@oxy.so/contracts';
import { createdAt, generatedId, timestamptz } from '@oxy.so/db';
import { users } from './users';

export const emailVerifications = pgTable(
  'email_verifications',
  {
    id: generatedId(),
    purpose: text({ enum: EMAIL_VERIFICATION_PURPOSES }).notNull(),
    /** `hashEmail` of the address the code went (or would have gone) to. */
    emailHash: text().notNull(),
    /**
     * The account the code is for (sign-in, re-verification, a new address). `null`
     * for a sign-up and for a decoy. `CASCADE`: a deleted account has nothing
     * left to prove.
     */
    userId: text().references(() => users.id, { onDelete: 'cascade' }),
    /** HMAC-SHA256 (server salt) of the row id and the code. */
    codeHash: text().notNull(),
    /** Wrong codes so far; the row stops accepting codes at the cap. */
    attempts: integer().notNull().default(0),
    expiresAt: timestamptz().notNull(),
    /** When the right code was given. */
    confirmedAt: timestamptz(),
    /**
     * `reauth` only: the one change the code confirms (`REAUTH_ACTIONS`). A
     * code asked for one change never authorises another.
     */
    reauthAction: text({ enum: REAUTH_ACTIONS }),
    /** SHA-256 hex of the ticket `confirm` returned. */
    ticketHash: text(),
    /** When the ticket was spent. */
    usedAt: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('email_verifications_ticket_hash_key').on(t.ticketHash),
    index('email_verifications_email_hash_created_at_idx').on(t.emailHash, t.createdAt),
    index('email_verifications_expires_at_idx').on(t.expiresAt),
    index('email_verifications_user_id_idx').on(t.userId),
    check(
      'email_verifications_purpose_check',
      sql`${t.purpose} in ('signup', 'signin', 'reauth', 'email_change')`,
    ),
    check(
      'email_verifications_ticket_check',
      sql`${t.ticketHash} is null or ${t.confirmedAt} is not null`,
    ),
    check(
      'email_verifications_used_check',
      sql`${t.usedAt} is null or ${t.ticketHash} is not null`,
    ),
    check('email_verifications_attempts_check', sql`${t.attempts} >= 0`),
    check(
      'email_verifications_reauth_action_check',
      sql`(${t.purpose} = 'reauth') = (${t.reauthAction} is not null) and (${t.reauthAction} is null or ${t.reauthAction} in (${sql.raw(REAUTH_ACTIONS.map((value) => `'${value}'`).join(', '))}))`,
    ),
  ],
);
