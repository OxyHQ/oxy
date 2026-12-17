/**
 * `subscriptions` — the legacy plan record, predating the Stripe cutover.
 *
 * Ported from `models/Subscription.ts`. Stripe writes to
 * `billing_subscriptions`; this table may still hold rows from before that
 * change, and `subscriptionPlan.ts:39` reads it as a fallback so premium gates
 * stay accurate for anyone who never migrated.
 *
 * ## No expiry sweep — deleting at `end_date` would be a data-loss bug
 *
 * Deleting a subscription when its period closes would destroy the record of
 * what the user bought, when it started, and what it entitled them to — while
 * the `status` enum has an `expired` value that is plainly what is meant. So
 * this table is deliberately NOT registered in `db/expiry.ts`: that registry
 * deletes rows.
 *
 * ## Expiry is DERIVED, `status` is a projection
 *
 * The authoritative facts are `end_date` and a `status` of `active`/`canceled`.
 * `expired` is derivable — `status <> 'canceled' and end_date <= now()` — so:
 *
 *   - **Every read filters expiry itself.** The ported query is
 *     `where user_id = $1 and status = 'active' and end_date > now()`. This is
 *     class (A) in `db/expiry.ts`'s taxonomy: correctness never depends on a job
 *     having run.
 *   - **A projection job materializes `status = 'expired'`** for the reads and
 *     dashboards that group by status, via
 *     `update subscriptions set status = 'expired' where status = 'active' and end_date <= now()`.
 *     `subscriptions_active_end_date_idx` exists to make that predicate a range
 *     scan rather than a table scan. Scheduling it belongs alongside the BullMQ
 *     repeatable jobs.
 *
 * A `GENERATED ALWAYS` column cannot express this: the expression would have to
 * read `now()`, which is not IMMUTABLE.
 *
 * ## `ON DELETE CASCADE`
 *
 * Unlike the wallet and the two ledgers, a subscription row is an ENTITLEMENT,
 * not money. The record of what was PAID lives in `billing_transactions`, which
 * is retained. An entitlement with no account to entitle is unusable and
 * unreconcilable, so it goes with the account.
 */

import { sql } from '@oxy.so/db/drizzle';
import { boolean, check, index, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { createdAt, generatedId, timestamptz, updatedAt } from '@oxy.so/db';
import { users } from './users';

/** Plan tiers. `basic` is the free floor, so it is also the default. */
export const SUBSCRIPTION_PLANS = ['basic', 'pro', 'business'] as const;

/**
 * `expired` is a materialized projection of `end_date <= now()`, never a fact a
 * writer asserts on its own — see the header.
 */
export const SUBSCRIPTION_STATUSES = ['active', 'canceled', 'expired'] as const;

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: generatedId(),
    /** `CASCADE` — an entitlement with no account behind it entitles nothing. */
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    plan: text({ enum: SUBSCRIPTION_PLANS }).notNull().default('basic'),
    status: text({ enum: SUBSCRIPTION_STATUSES }).notNull().default('active'),
    startDate: timestamptz().notNull().defaultNow(),
    /** The period deadline. Expiry is derived from it; nothing deletes on it. */
    endDate: timestamptz().notNull(),
    autoRenew: boolean().notNull().default(true),
    paymentMethod: text(),
    latestInvoice: text(),

    // ---- entitlements ------------------------------------------------------
    // A nested object with a fully known shape: six real columns, not `jsonb`.
    // The serializer reassembles them into the `features` object the wire
    // contract promises (`utils/subscriptionResponse.ts:86`).
    featureAnalytics: boolean().notNull().default(false),
    featurePremiumBadge: boolean().notNull().default(false),
    featureUnlimitedFollowing: boolean().notNull().default(false),
    featureHigherUploadLimits: boolean().notNull().default(false),
    featurePromotedPosts: boolean().notNull().default(false),
    featureBusinessTools: boolean().notNull().default(false),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Every read leads with the owner: `findOne({userId, status, plan})`
    // (`subscriptionPlan.ts:39`), `findOne({userId})`
    // (`subscription.controller.ts:30`), and
    // `findOneAndUpdate({userId, status: {$ne: 'canceled'}})` (`:63`). A
    // standalone `(user_id)` index would be redundant against this, and there is
    // no `(status)` index: no query filters this table by status alone.
    index('subscriptions_user_id_status_idx').on(t.userId, t.status),
    // The replacement for the TTL index: the range scan the expiry projection
    // runs, narrowed to the only rows it can act on.
    index('subscriptions_active_end_date_idx').on(t.endDate).where(sql`${t.status} = 'active'`),

    check(
      'subscriptions_plan_check',
      sql`${t.plan} in (${sql.raw(SUBSCRIPTION_PLANS.map((value) => `'${value}'`).join(', '))})`,
    ),
    check(
      'subscriptions_status_check',
      sql`${t.status} in (${sql.raw(SUBSCRIPTION_STATUSES.map((value) => `'${value}'`).join(', '))})`,
    ),
  ],
);
