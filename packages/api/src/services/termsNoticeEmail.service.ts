/**
 * The one-off send of the Terms & Privacy Policy notice email. Run by hand with
 * `scripts/send-terms-notice-emails.ts`, never from a cron, a startup hook or a
 * deploy step.
 *
 * Recipients: every active personal local account with an email, whose address
 * is not suppressed for everybody (a hard bounce, a complaint or a manual stop),
 * and which has neither been sent this version's email nor accepted it at
 * sign-up. An account's email is only ever set after a code sent to it was
 * entered (sign-up and email change), which is what makes it verified.
 *
 * Idempotent and resumable: `email_sent_at` is written per account as it is
 * sent, under a row lock, so a second run (or a concurrent one) skips it. A
 * process killed between the relay accepting a message and the commit sends that
 * one again on the next run; no account is ever silently skipped.
 */

import { and, asc, count, countDistinct, eq, gt, isNull, or, sql } from '@oxy.so/db/drizzle';
import { OXY_TERMS_NOTICE_PERIOD_DAYS, OXY_TERMS_VERSION } from '@oxy.so/contracts';
import { getDb } from '../config/postgres';
import { EMAIL_DOMAIN } from '../config/email.config';
import { accountTermsNotices } from '../db/schema/accountTermsNotices';
import { emailSuppressions } from '../db/schema/emailSuppressions';
import { users } from '../db/schema/users';
import { logger } from '../utils/logger';
import {
  renderTermsNoticeEmail,
  termsNoticeLanguage,
  type TermsNoticeLanguage,
  type TermsNoticeMail,
} from './termsNotice.mail';

/** Stop the run when this many sends in a row fail: the relay is not working. */
const MAX_CONSECUTIVE_FAILURES = 10;

const DAY_MS = 24 * 60 * 60 * 1000;

/** From when the current version applies to an account told about it at `noticedAt`. */
function termsNoticeEffectiveAt(noticedAt: Date): Date {
  return new Date(noticedAt.getTime() + OXY_TERMS_NOTICE_PERIOD_DAYS * DAY_MS);
}

/**
 * The accounts that are told: a person's own account on this server.
 * Organizations, bots and other managed accounts are operated by people who are
 * told on their own account; agent, automated and federated rows are not users.
 */
const noticedAccounts = and(
  eq(users.kind, 'personal'),
  eq(users.type, 'local'),
  eq(users.accountStatus, 'active'),
);

export type DeliverTermsNotice = (
  message: TermsNoticeMail & { to: string; messageId: string },
) => Promise<unknown>;

const address = sql<string>`lower(btrim(${users.email}))`;

/** One page of recipients, by account id after `after`. */
function recipients(after: string | undefined, now: Date) {
  return {
    notice: and(
      eq(accountTermsNotices.accountId, users.id),
      eq(accountTermsNotices.version, OXY_TERMS_VERSION),
    ),
    suppression: and(
      isNull(emailSuppressions.userId),
      eq(emailSuppressions.address, address),
      or(isNull(emailSuppressions.expiresAt), gt(emailSuppressions.expiresAt, now)),
    ),
    where: and(
      noticedAccounts,
      sql`btrim(coalesce(${users.email}, '')) like '%_@_%._%'`,
      isNull(emailSuppressions.id),
      isNull(accountTermsNotices.emailSentAt),
      isNull(accountTermsNotices.acceptedAt),
      after === undefined ? undefined : gt(users.id, after),
    ),
  };
}

/** `n***@e***.com`: enough to check a sample, not enough to be an address. */
function maskAddress(email: string): string {
  const [local = '', domain = ''] = email.trim().split('@');
  const labels = domain.split('.');
  return `${local.slice(0, 1)}***@${domain.slice(0, 1)}***.${labels[labels.length - 1]}`;
}

export interface TermsNoticeEmailPreview {
  version: string;
  recipients: number;
  distinctAddresses: number;
  sampleRecipients: { accountId: string; email: string; language: TermsNoticeLanguage }[];
  sampleEmail: TermsNoticeMail;
}

/** What a send would reach. Reads only. */
export async function previewTermsNoticeEmails(now = new Date()): Promise<TermsNoticeEmailPreview> {
  const db = getDb();
  const query = recipients(undefined, now);
  const [totals] = await db
    .select({ recipients: count(), distinctAddresses: countDistinct(address) })
    .from(users)
    .leftJoin(accountTermsNotices, query.notice)
    .leftJoin(emailSuppressions, query.suppression)
    .where(query.where);
  const sample = await db
    .select({ id: users.id, email: users.email, languages: users.languages })
    .from(users)
    .leftJoin(accountTermsNotices, query.notice)
    .leftJoin(emailSuppressions, query.suppression)
    .where(query.where)
    .orderBy(asc(users.id))
    .limit(5);
  return {
    version: OXY_TERMS_VERSION,
    recipients: totals?.recipients ?? 0,
    distinctAddresses: totals?.distinctAddresses ?? 0,
    sampleRecipients: sample.map((row) => ({
      accountId: row.id,
      email: maskAddress(row.email ?? ''),
      language: termsNoticeLanguage(row.languages ?? []),
    })),
    sampleEmail: renderTermsNoticeEmail({
      language: 'en',
      username: 'example',
      effectiveAt: termsNoticeEffectiveAt(now),
    }),
  };
}

export interface TermsNoticeEmailResult {
  sent: number;
  failed: number;
  /** Taken by a concurrent run, or sent or accepted since the page was read. */
  skipped: number;
  /** True when the run gave up after consecutive failures. */
  aborted: boolean;
}

/**
 * Send one account its notice. One transaction creates the account's row if it
 * has none, locks it while the message goes out and marks it, so a failed send
 * leaves the account as it was.
 *
 * The email must itself give a full notice period: an account whose row is
 * older (the retired in-app notice made some) has its effective date moved to a
 * period from now (later is always allowed; earlier never is).
 */
async function sendOne(
  account: { id: string; email: string; username: string | null; languages: string[] | null },
  deliver: DeliverTermsNotice,
  now: Date,
): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    await tx
      .insert(accountTermsNotices)
      .values({
        accountId: account.id,
        version: OXY_TERMS_VERSION,
        noticedAt: now,
        effectiveAt: termsNoticeEffectiveAt(now),
      })
      .onConflictDoNothing();
    const current = and(
      eq(accountTermsNotices.accountId, account.id),
      eq(accountTermsNotices.version, OXY_TERMS_VERSION),
    );
    const [notice] = await tx
      .select({ effectiveAt: accountTermsNotices.effectiveAt })
      .from(accountTermsNotices)
      .where(
        and(
          current,
          isNull(accountTermsNotices.emailSentAt),
          isNull(accountTermsNotices.acceptedAt),
        ),
      )
      .for('update', { skipLocked: true });
    if (!notice) return false;

    const effectiveAt = new Date(
      Math.max(notice.effectiveAt.getTime(), termsNoticeEffectiveAt(now).getTime()),
    );
    await deliver({
      ...renderTermsNoticeEmail({
        language: termsNoticeLanguage(account.languages ?? []),
        username: account.username,
        effectiveAt,
      }),
      to: account.email.trim(),
      messageId: `<terms-notice-${OXY_TERMS_VERSION}-${account.id}@${EMAIL_DOMAIN}>`,
    });
    await tx.update(accountTermsNotices).set({ emailSentAt: now, effectiveAt }).where(current);
    return true;
  });
}

export async function sendTermsNoticeEmails(options: {
  deliver: DeliverTermsNotice;
  batchSize?: number;
  /** Stop after this many accounts have been tried. */
  limit?: number;
  /** Wait between two messages, to stay under the relay's rate. */
  pauseMs?: number;
  now?: () => Date;
  onBatch?: (progress: TermsNoticeEmailResult) => void;
}): Promise<TermsNoticeEmailResult> {
  const { deliver, batchSize = 100, limit = Number.POSITIVE_INFINITY, pauseMs = 100 } = options;
  const now = options.now ?? (() => new Date());
  const result: TermsNoticeEmailResult = { sent: 0, failed: 0, skipped: 0, aborted: false };
  let tried = 0;
  let consecutiveFailures = 0;
  let cursor: string | undefined;

  while (tried < limit) {
    const query = recipients(cursor, now());
    const batch = await getDb()
      .select({
        id: users.id,
        email: users.email,
        username: users.username,
        languages: users.languages,
      })
      .from(users)
      .leftJoin(accountTermsNotices, query.notice)
      .leftJoin(emailSuppressions, query.suppression)
      .where(query.where)
      .orderBy(asc(users.id))
      .limit(Math.min(batchSize, limit - tried));
    if (batch.length === 0) break;

    for (const account of batch) {
      cursor = account.id;
      tried++;
      try {
        const sent = await sendOne({ ...account, email: account.email ?? '' }, deliver, now());
        result[sent ? 'sent' : 'skipped']++;
        consecutiveFailures = 0;
      } catch (error) {
        result.failed++;
        consecutiveFailures++;
        // The id only: a relay error can quote the recipient's address.
        logger.error('Terms notice email failed', {
          component: 'termsNoticeEmail',
          accountId: account.id,
          code: (error as { code?: unknown }).code,
        });
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          result.aborted = true;
          return result;
        }
      }
      if (pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    options.onBatch?.({ ...result });
  }
  return result;
}
