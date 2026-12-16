/**
 * `account_terms_notices` — one account's advance notice of one version of the
 * unified Terms & Privacy Policy (`OXY_TERMS_VERSION`, `@oxy.so/contracts`).
 *
 * Two ways a row is born:
 *
 *  - An EXISTING account is told about the version when the email job reaches
 *    it: `noticed_at` is that moment and `effective_at` is 30 days later. The
 *    retired in-app notice also made such rows, on an app's first read; they are
 *    kept.
 *  - A NEW account accepts the version at sign-up: `noticed_at`, `effective_at`
 *    and `accepted_at` are the sign-up, so there is nothing to announce.
 *
 * The email job may move `effective_at` later, never earlier, so the email also
 * gives a full notice period (`services/termsNoticeEmail.service.ts`).
 *
 * No IP is stored (the no-IP invariant): the account, the version and the times
 * are the whole record. Rows of past versions are kept as that record.
 */

import { sql } from '@oxy.so/db/drizzle';
import { check, pgTable, primaryKey, text } from '@oxy.so/db/drizzle/pg-core';
import { createdAt, timestamptz, updatedAt } from '@oxy.so/db';
import { users } from './users';

export const accountTermsNotices = pgTable(
  'account_terms_notices',
  {
    /** `CASCADE`: the notice has no meaning without the account. */
    accountId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The announced version, `YYYY-MM-DD`. */
    version: text().notNull(),
    noticedAt: timestamptz().notNull(),
    /** From when the version applies to this account. */
    effectiveAt: timestamptz().notNull(),
    /** The person closed the in-app notice, while there was one. Nothing writes it now. */
    dismissedAt: timestamptz(),
    /** The account accepted the version at sign-up. */
    acceptedAt: timestamptz(),
    /** When the notice email was handed to the mail relay; NULL until then. */
    emailSentAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.version] }),
    check('account_terms_notices_effective_check', sql`${t.effectiveAt} >= ${t.noticedAt}`),
  ],
);
