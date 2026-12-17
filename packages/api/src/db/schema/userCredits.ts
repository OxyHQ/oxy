/**
 * `user_credits` — one API-credit balance per account.
 *
 * Ported from `models/UserCredits.ts`.
 *
 * ## The primary key IS the account id
 *
 * `UserCredits._id` is a String holding the user id, and the row is created by
 * upserting on it (`routes/credits.ts:13`). That makes this a 1:1 extension of
 * `users`, so its key is `user_id`: a plain `text().primaryKey()` with a real
 * foreign key and NO generator, because the value is always supplied by the
 * caller. This is the content-addressed-id exception `CONVENTIONS.md`
 * records — a table whose id comes from somewhere else says so by having no
 * default.
 *
 * ## Credits are integer counts, so `bigint`, not `numeric` and never a float
 *
 * A credit is indivisible: every writer moves whole credits
 * (`billing.ts:366`, `:461`; usage rounds up at `credits.ts:76`). `bigint`
 * rather than `integer` for the same reason the money columns are: a spendable
 * balance must not carry a ceiling it can silently grow into.
 *
 * ## The concurrency guarantee lives in `db/credits.ts`
 *
 * `refreshCreditsIfNeeded` and `deductCredits` are OPTIMISTIC-CONCURRENCY
 * updates, not plain writes — a compare-and-set on `last_refresh` and a
 * balance-guarded decrement. A read-modify-write would lose that silently and
 * let two racing deductions both succeed. The guarded statements are in
 * `db/credits.ts`; the CHECKs below are the second line, catching any OTHER
 * write path that would drive a balance negative.
 *
 * Those CHECKs are deliberate: a negative credit balance is the exact failure
 * the guarded updates exist to prevent, so a write that would produce one fails
 * and names the row rather than storing it.
 *
 * ## `ON DELETE CASCADE`
 *
 * Unlike the wallet and the two ledgers, credits are a non-transferable
 * entitlement to API usage and this row is a 1:1 extension of the account — it
 * cannot outlive it or be reconciled without it. The record of the PAYMENT that
 * bought them is retained in `billing_transactions`, which does not cascade.
 */

import { sql } from '@oxy.so/db/drizzle';
import { bigint, check, pgTable, text, uniqueIndex } from '@oxy.so/db/drizzle/pg-core';
import { createdAt, timestamptz, updatedAt } from '@oxy.so/db';
import { users } from './users';

/** Free credits a new account starts with, and the ceiling a refresh restores. */
export const DEFAULT_FREE_CREDITS = 1000;
/** Displayed as the daily allowance. Read by the client, not by the refresh. */
export const DEFAULT_DAILY_CREDIT_REFRESH = 300;
/** How long a free balance must go untouched before a refresh may restore it. */
export const CREDIT_REFRESH_INTERVAL_HOURS = 24;

export const userCredits = pgTable(
  'user_credits',
  {
    /**
     * The account. Primary key AND foreign key — one row per user, so there is
     * no second identifier to invent.
     */
    userId: text()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),

    // ---- balance -----------------------------------------------------------
    // A nested object with a fully known shape: real columns, not `jsonb`.
    /** Refreshed back up to `credits_free_limit` at most once every 24h. */
    creditsFree: bigint({ mode: 'number' }).notNull().default(DEFAULT_FREE_CREDITS),
    /** The ceiling a refresh restores `credits_free` to. Per-account, so a column. */
    creditsFreeLimit: bigint({ mode: 'number' }).notNull().default(DEFAULT_FREE_CREDITS),
    creditsDailyRefresh: bigint({ mode: 'number' }).notNull().default(DEFAULT_DAILY_CREDIT_REFRESH),
    /** The compare-and-set column that makes a refresh happen at most once. */
    creditsLastRefresh: timestamptz().notNull().defaultNow(),
    /** Purchased credits. Spent BEFORE free credits — see `db/credits.ts`. */
    creditsPaid: bigint({ mode: 'number' }).notNull().default(0),

    /** Resolves a Stripe webhook back to the account (`billing.ts:387`). */
    stripeCustomerId: text(),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // PARTIAL (most accounts have never touched Stripe) and UNIQUE.
    // `billing.ts:387` resolves the account for a subscription
    // webhook with `findOne({stripeCustomerId})` — a `findOne` IS a uniqueness
    // assumption, and if two accounts shared a customer id that webhook would
    // credit whichever row came back first. Stating it here means such a write
    // fails and names the pair instead, which is the correct outcome: the
    // application cannot tell them apart either.
    uniqueIndex('user_credits_stripe_customer_id_key')
      .on(t.stripeCustomerId)
      .where(sql`${t.stripeCustomerId} is not null`),

    // The second line behind `db/credits.ts`'s guards — see the header.
    check('user_credits_credits_free_check', sql`${t.creditsFree} >= 0`),
    check('user_credits_credits_paid_check', sql`${t.creditsPaid} >= 0`),
  ],
);
