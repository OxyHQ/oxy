/**
 * The legal-moderation mail outbox (`moderation_mail_outbox`): writing a row in
 * the transaction of the change it announces, and the worker that sends it.
 *
 * At least once, the way `contentClaimNotification.worker.ts` sends a claim's
 * emails: due rows are claimed under a lease (`FOR UPDATE SKIP LOCKED`, so
 * several API tasks share the work), sent through the platform's system mailer,
 * retried with exponential backoff (1 minute doubling, capped at 6 hours) until
 * sent or dead-lettered after {@link MODERATION_MAIL_MAX_ATTEMPTS}. A row whose
 * recipient has no address dead-letters at once: there is nobody to retry for.
 */

import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from '@oxy.so/db/drizzle';
import { uuidv7 } from '@oxy.so/db';
import { getDb, type Database, type DatabaseOrTransaction } from '../../config/postgres';
import {
  MODERATION_MAIL_MAX_ATTEMPTS,
  type ModerationMailPurpose,
  moderationMailOutbox,
  users,
} from '../../db/schema';
import { logBackgroundFailure } from '../../utils/databaseReadOnly';
import { logger } from '../../utils/logger';
import { openSecret, sealSecret } from '../../utils/secretBox';
import { htmlPage, sendSystem } from '../accountEmail.mail';

export const MODERATION_MAIL_LEASE_MS = 2 * 60_000;
const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_POLL_INTERVAL_MS = 30_000;
const MAX_RECORDED_ERROR_LENGTH = 500;

function addressContext(id: string): string {
  return `moderation-mail|${id}`;
}

export interface QueueModerationMailInput {
  purpose: ModerationMailPurpose;
  subject: string;
  /** Paragraphs, separated by blank lines in the text part and one `<p>` each in the HTML part. */
  paragraphs: readonly string[];
  /** What the email is about, for support. */
  subjectType: 'statement' | 'authority_order' | 'content_claim';
  subjectRefId: string;
  /** An Oxy account, addressed by its current email at send time… */
  toUserId?: string;
  /** …or an external address, sealed here. */
  toAddress?: string;
  sendAfter?: Date;
}

/** The body as it is stored: the paragraphs, blank-line separated. */
function bodyOf(paragraphs: readonly string[]): string {
  return paragraphs.join('\n\n');
}

/** Write one email to the outbox, inside the caller's transaction. Returns its id. */
export async function queueModerationMail(
  db: DatabaseOrTransaction,
  input: QueueModerationMailInput,
): Promise<string> {
  if ((input.toUserId === undefined) === (input.toAddress === undefined)) {
    throw new Error('A moderation email has exactly one recipient');
  }
  const id = uuidv7();
  await db.insert(moderationMailOutbox).values({
    id,
    purpose: input.purpose,
    toUserId: input.toUserId ?? null,
    toAddressCiphertext: input.toAddress ? sealSecret(input.toAddress, addressContext(id)) : null,
    subject: input.subject,
    bodyText: bodyOf(input.paragraphs),
    subjectType: input.subjectType,
    subjectRefId: input.subjectRefId,
    // Explicit, from this task's clock: a database default can read a hair later than a worker's `now`.
    sendAfter: input.sendAfter ?? new Date(),
    nextAttemptAt: input.sendAfter ?? new Date(),
  });
  return id;
}

/** Delay before attempt `attempts + 1`, after `attempts` failures. */
export function moderationMailBackoffMs(attempts: number): number {
  const exponent = Math.max(attempts - 1, 0);
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.min(exponent, 20), MAX_BACKOFF_MS);
}

/** What the worker sends through: the system mailer, a seam for tests. */
export type ModerationMailSender = (message: {
  to: string;
  subject: string;
  text: string;
  html: string;
}) => Promise<void>;

export interface ModerationMailBatchOptions {
  ownerId: string;
  batchSize?: number;
  leaseMs?: number;
  send?: ModerationMailSender;
  now?: () => Date;
}

export interface ModerationMailBatchResult {
  claimed: number;
  sent: number;
  failed: number;
  deadLettered: number;
}

/** A row that cannot be sent to anyone: dead-lettered at once. */
class Undeliverable extends Error {}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > MAX_RECORDED_ERROR_LENGTH
    ? `${message.slice(0, MAX_RECORDED_ERROR_LENGTH)}…`
    : message;
}

function claimable(db: Database, now: Date, claimedBefore: Date, limit: number) {
  return db
    .select({ id: moderationMailOutbox.id })
    .from(moderationMailOutbox)
    .where(
      and(
        isNull(moderationMailOutbox.sentAt),
        isNull(moderationMailOutbox.failedAt),
        lte(moderationMailOutbox.sendAfter, now),
        // Never attempted: due at once (`next_attempt_at` defaults to the DATABASE's now(),
        // which this task's clock can be behind); only a failure's backoff is read against `now`.
        or(eq(moderationMailOutbox.attempts, 0), lte(moderationMailOutbox.nextAttemptAt, now)),
        or(
          isNull(moderationMailOutbox.claimedAt),
          lt(moderationMailOutbox.claimedAt, claimedBefore),
        ),
      ),
    )
    .orderBy(asc(moderationMailOutbox.nextAttemptAt))
    .limit(limit)
    .for('update', { skipLocked: true });
}

async function addressOf(row: typeof moderationMailOutbox.$inferSelect): Promise<string> {
  if (row.toAddressCiphertext) {
    return openSecret(row.toAddressCiphertext, addressContext(row.id));
  }
  if (!row.toUserId) throw new Undeliverable('An email with no recipient');
  const [account] = await getDb()
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, row.toUserId))
    .limit(1);
  if (!account?.email) throw new Undeliverable('The account has no email address');
  return account.email;
}

export async function runModerationMailBatch(
  options: ModerationMailBatchOptions,
): Promise<ModerationMailBatchResult> {
  const db = getDb();
  const now = options.now ?? (() => new Date());
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const leaseMs = options.leaseMs ?? MODERATION_MAIL_LEASE_MS;
  const send: ModerationMailSender = options.send ?? sendSystem;
  const claimTime = now();

  const claimed = await db
    .update(moderationMailOutbox)
    .set({ claimedAt: claimTime, claimedBy: options.ownerId })
    .where(
      inArray(
        moderationMailOutbox.id,
        claimable(db, claimTime, new Date(claimTime.getTime() - leaseMs), batchSize),
      ),
    )
    .returning();

  const result: ModerationMailBatchResult = {
    claimed: claimed.length,
    sent: 0,
    failed: 0,
    deadLettered: 0,
  };

  const ownedBy = (id: string) =>
    and(
      eq(moderationMailOutbox.id, id),
      eq(moderationMailOutbox.claimedBy, options.ownerId),
      isNull(moderationMailOutbox.sentAt),
    );

  for (const row of claimed) {
    const attempts = row.attempts + 1;
    let error: string | null = null;
    let deadLetter = false;
    try {
      await send({
        to: await addressOf(row),
        subject: row.subject,
        text: row.bodyText,
        html: htmlPage(row.bodyText.split('\n').filter((line) => line.length > 0)),
      });
    } catch (caught) {
      error = describeError(caught);
      deadLetter = caught instanceof Undeliverable || attempts >= MODERATION_MAIL_MAX_ATTEMPTS;
    }

    if (error === null) {
      const sent = await db
        .update(moderationMailOutbox)
        .set({ attempts, sentAt: now(), lastError: null })
        .where(ownedBy(row.id))
        .returning({ id: moderationMailOutbox.id });
      if (sent.length === 1) result.sent += 1;
      continue;
    }

    await db
      .update(moderationMailOutbox)
      .set({
        attempts,
        lastError: error,
        claimedAt: null,
        claimedBy: null,
        nextAttemptAt: new Date(now().getTime() + moderationMailBackoffMs(attempts)),
        ...(deadLetter ? { failedAt: now() } : {}),
      })
      .where(ownedBy(row.id));
    result.failed += 1;
    if (deadLetter) result.deadLettered += 1;
    // No address and no body: the id, the purpose and the error only.
    logger.warn('[ModerationMail] Send failed', {
      mailId: row.id,
      purpose: row.purpose,
      subjectType: row.subjectType,
      attempts,
      deadLetter,
      error,
    });
  }

  return result;
}

/** Emails still owed, for the health surface and tests. */
export async function countPendingModerationMail(): Promise<number> {
  const [row] = await getDb()
    .select({ count: sql<number>`count(*)::int` })
    .from(moderationMailOutbox)
    .where(and(isNull(moderationMailOutbox.sentAt), isNull(moderationMailOutbox.failedAt)));
  return row?.count ?? 0;
}

const WORKER_OWNER_ID = `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;
let timer: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;

async function tick(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;
  try {
    await runModerationMailBatch({ ownerId: WORKER_OWNER_ID });
  } catch (error) {
    logBackgroundFailure('[ModerationMail] Batch failed', error);
  } finally {
    tickInFlight = false;
  }
}

/** Always on: a person is owed their statement of reasons, an authority its acknowledgement. */
export function startModerationMailWorker(): boolean {
  if (timer) return true;
  timer = setInterval(() => void tick(), DEFAULT_POLL_INTERVAL_MS);
  timer.unref?.();
  void tick();
  logger.info('[ModerationMail] Worker started', {
    ownerId: WORKER_OWNER_ID,
    intervalMs: DEFAULT_POLL_INTERVAL_MS,
  });
  return true;
}

export function stopModerationMailWorker(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
