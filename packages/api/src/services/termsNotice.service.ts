/**
 * The advance notice of a Terms & Privacy Policy change, per account.
 *
 * The version, the documents' addresses and the notice period are constants of
 * `@oxy.so/contracts` (never configuration). The record is
 * `account_terms_notices`; the notice email is `termsNoticeEmail.service.ts`.
 */

import { and, eq, isNull } from 'drizzle-orm';
import {
  OXY_PRIVACY_URL,
  OXY_TERMS_NOTICE_PERIOD_DAYS,
  OXY_TERMS_URL,
  OXY_TERMS_VERSION,
  type TermsNotice,
} from '@oxy.so/contracts';
import { getDb, type DatabaseOrTransaction } from '../config/postgres';
import { accountTermsNotices } from '../db/schema/accountTermsNotices';
import { users } from '../db/schema/users';
import { ConflictError } from '../utils/error';

const DAY_MS = 24 * 60 * 60 * 1000;

/** From when the current version applies to an account told about it at `noticedAt`. */
export function termsNoticeEffectiveAt(noticedAt: Date): Date {
  return new Date(noticedAt.getTime() + OXY_TERMS_NOTICE_PERIOD_DAYS * DAY_MS);
}

/**
 * The accounts that are told: a person's own account on this server.
 * Organizations, bots and other managed accounts are operated by people who are
 * told on their own account; agent, automated and federated rows are not users.
 */
export const noticedAccounts = and(
  eq(users.kind, 'personal'),
  eq(users.type, 'local'),
  eq(users.accountStatus, 'active'),
);

type NoticeRow = typeof accountTermsNotices.$inferSelect;

const currentNoticeOf = (accountId: string) =>
  and(
    eq(accountTermsNotices.accountId, accountId),
    eq(accountTermsNotices.version, OXY_TERMS_VERSION),
  );

async function findNotice(accountId: string): Promise<NoticeRow | undefined> {
  const [row] = await getDb()
    .select()
    .from(accountTermsNotices)
    .where(currentNoticeOf(accountId))
    .limit(1);
  return row;
}

/**
 * Give an existing account its notice of the current version, if it has none:
 * the notice period starts now. Concurrent callers keep the first one's times.
 */
export async function startTermsNotice(accountId: string, now = new Date()): Promise<void> {
  await getDb()
    .insert(accountTermsNotices)
    .values({
      accountId,
      version: OXY_TERMS_VERSION,
      noticedAt: now,
      effectiveAt: termsNoticeEffectiveAt(now),
    })
    .onConflictDoNothing();
}

/**
 * A new account accepts the current version as it signs up, in the transaction
 * that creates it: it has nothing to be told.
 */
export async function recordSignupTermsAcceptance(
  db: DatabaseOrTransaction,
  accountId: string,
  now = new Date(),
): Promise<void> {
  await db.insert(accountTermsNotices).values({
    accountId,
    version: OXY_TERMS_VERSION,
    noticedAt: now,
    effectiveAt: now,
    acceptedAt: now,
  });
}

function toNotice(row: NoticeRow): TermsNotice {
  return {
    version: row.version,
    termsUrl: OXY_TERMS_URL,
    privacyUrl: OXY_PRIVACY_URL,
    noticedAt: row.noticedAt.toISOString(),
    effectiveAt: row.effectiveAt.toISOString(),
    dismissedAt: row.dismissedAt?.toISOString() ?? null,
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
  };
}

/**
 * The account's notice of the current version, or null when the account takes
 * none. Serving it for the first time is what notifies an existing account, so
 * the in-app notice never waits on the email.
 */
export async function readTermsNotice(
  accountId: string,
  now = new Date(),
): Promise<TermsNotice | null> {
  let row = await findNotice(accountId);
  if (!row) {
    const [account] = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, accountId), noticedAccounts))
      .limit(1);
    if (!account) return null;
    await startTermsNotice(accountId, now);
    row = await findNotice(accountId);
  }
  return row ? toNotice(row) : null;
}

/** Record that the person closed the in-app notice. The first time is kept. */
export async function dismissTermsNotice(
  accountId: string,
  version: string,
  now = new Date(),
): Promise<TermsNotice | null> {
  if (version !== OXY_TERMS_VERSION) {
    throw new ConflictError('This is not the current terms version');
  }
  if (!(await readTermsNotice(accountId, now))) return null;
  await getDb()
    .update(accountTermsNotices)
    .set({ dismissedAt: now })
    .where(and(currentNoticeOf(accountId), isNull(accountTermsNotices.dismissedAt)));
  return readTermsNotice(accountId, now);
}
