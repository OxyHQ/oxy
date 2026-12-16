/**
 * `identity_signal_outbox` — the accounts whose identity signals CrowdSource may
 * need to hear about (`services/identitySignals/`, `docs/ethos/identity-signals.md`).
 *
 * One row per account, not one per change: a signal states the CURRENT facts, so
 * only the latest matters. The row says "derive again" (`due_at`), never what to
 * send, so nothing here holds a country, a date of birth or a linked id.
 *
 * Rows are written by the triggers in `identitySignalTriggers.ts`, in the
 * transaction that changed a source fact, and by the backfill through the same
 * SQL function. `CASCADE`: an erased account has nothing left to report, and
 * CrowdSource erases it on the `account.deleted` event.
 */

import { sql } from '@oxy.so/db/drizzle';
import { boolean, index, integer, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { createdAt, timestamptz, updatedAt } from '@oxy.so/db';
import { users } from './users';

export const identitySignalOutbox = pgTable(
  'identity_signal_outbox',
  {
    userId: text()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Bumped by every source change, so a send never settles a newer change. */
    version: integer().notNull().default(1),
    /** When the facts are next to be derived and sent; NULL when nothing is owed. */
    dueAt: timestamptz(),
    /** Consecutive failed sends. */
    attempts: integer().notNull().default(0),
    claimedAt: timestamptz(),
    claimedBy: text(),
    /**
     * CrowdSource may hold `outsideEea: true` for this account, so ceasing to be
     * outside must be reported. Set BEFORE such a signal is sent: a lost answer
     * must still be retracted later.
     */
    reportedOutside: boolean().notNull().default(false),
    /** SHA-256 of the signal CrowdSource last acknowledged; an equal one is not resent. */
    sentDigest: text(),
    /** HTTP status of the last failed send; NULL after a success or when nothing answered. */
    lastStatus: integer(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // The worker's claim.
    index('identity_signal_outbox_due_at_idx').on(t.dueAt).where(sql`${t.dueAt} is not null`),
  ],
);
