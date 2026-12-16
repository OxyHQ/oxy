/**
 * Drains `identity_signal_outbox` into CrowdSource.
 *
 * At least once, and never dead-lettered: a signal turns protections on and
 * takes a person's "outside the EEA" back, so a failure is retried (1 minute
 * doubling, capped at 6 hours) until it succeeds. That covers CrowdSource being
 * down and CrowdSource not yet accepting this application (401/403). The one
 * answer no retry changes is `region_not_eligible`, which CrowdSource asks
 * senders to drop.
 *
 * One claim per account, so two signals about one person are never in flight at
 * once. Logs carry counts and HTTP statuses only: no ids, no facts.
 */

import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { canAttestWorkloadIdentity } from '@oxy.so/core/server';
import { sqlStateOf } from '@oxy.so/db';
import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from '@oxy.so/db/drizzle';
import { getDb } from '../../config/postgres';
import { identitySignalOutbox as outbox } from '../../db/schema/identitySignalOutbox';
import { isDatabaseReadOnlyError, logBackgroundFailure } from '../../utils/databaseReadOnly';
import { logger } from '../../utils/logger';
import { describeSendFailure, sendIdentitySignal, type SendIdentitySignal } from './crowdSource';
import { deriveIdentitySignals, identitySignalDigest, type IdentitySignal } from './derive';

const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
/** Longer than a whole batch of timed-out sends. */
const LEASE_MS = 10 * 60 * 1000;
/** Far under CrowdSource's 600 writes a minute per application. */
const BATCH_SIZE = 25;
const POLL_INTERVAL_MS = 15_000;

export function identitySignalBackoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.min(Math.max(attempts - 1, 0), 20), MAX_BACKOFF_MS);
}

export interface IdentitySignalBatchOptions {
  ownerId: string;
  send?: SendIdentitySignal;
  now?: () => Date;
}

export interface IdentitySignalBatchResult {
  claimed: number;
  sent: number;
  /** Nothing to say, or CrowdSource already has it. */
  skipped: number;
  refused: number;
  failed: number;
  /** HTTP status (or `other`: no answer from CrowdSource) of the failures, by count. */
  failures: Record<string, number>;
}

interface Claim {
  userId: string;
  version: number;
  attempts: number;
  reportedOutside: boolean;
  sentDigest: string | null;
}

/**
 * Release a claim. `dueAt` applies only if the account has not changed since it
 * was claimed; otherwise the change's own mark stands.
 */
async function release(
  claim: Claim,
  ownerId: string,
  dueAt: Date | null,
  set: Partial<typeof outbox.$inferInsert> = {},
): Promise<void> {
  const next = dueAt === null ? sql`null` : sql`${sql.param(dueAt, outbox.dueAt)}`;
  await getDb()
    .update(outbox)
    .set({
      ...set,
      claimedAt: null,
      claimedBy: null,
      dueAt: sql`case when ${outbox.version} = ${claim.version} then ${next}::timestamptz else ${outbox.dueAt} end`,
    })
    .where(and(eq(outbox.userId, claim.userId), eq(outbox.claimedBy, ownerId)));
}

/** Forget an account CrowdSource holds nothing about, unless it changed meanwhile. */
async function forget(claim: Claim, ownerId: string): Promise<void> {
  const removed = await getDb()
    .delete(outbox)
    .where(
      and(
        eq(outbox.userId, claim.userId),
        eq(outbox.claimedBy, ownerId),
        eq(outbox.version, claim.version),
      ),
    )
    .returning({ userId: outbox.userId });
  if (removed.length === 0) await release(claim, ownerId, null);
}

export async function runIdentitySignalBatch(
  options: IdentitySignalBatchOptions,
): Promise<IdentitySignalBatchResult> {
  const db = getDb();
  const now = options.now ?? (() => new Date());
  const send = options.send ?? sendIdentitySignal;
  const claimTime = now();

  const claimed: Claim[] = await db
    .update(outbox)
    .set({ claimedAt: claimTime, claimedBy: options.ownerId })
    .where(
      inArray(
        outbox.userId,
        db
          .select({ userId: outbox.userId })
          .from(outbox)
          .where(
            and(
              lte(outbox.dueAt, claimTime),
              or(
                isNull(outbox.claimedAt),
                lt(outbox.claimedAt, new Date(claimTime.getTime() - LEASE_MS)),
              ),
            ),
          )
          .orderBy(asc(outbox.dueAt))
          .limit(BATCH_SIZE)
          .for('update', { skipLocked: true }),
      ),
    )
    .returning({
      userId: outbox.userId,
      version: outbox.version,
      attempts: outbox.attempts,
      reportedOutside: outbox.reportedOutside,
      sentDigest: outbox.sentDigest,
    });

  const result: IdentitySignalBatchResult = {
    claimed: claimed.length,
    sent: 0,
    skipped: 0,
    refused: 0,
    failed: 0,
    failures: {},
  };

  for (const claim of claimed) {
    try {
      const derived = await deriveIdentitySignals(claim.userId, now());
      const signal: IdentitySignal | null =
        derived.outside ?? (claim.reportedOutside ? { outsideEea: false } : null);
      if (!signal) {
        await forget(claim, options.ownerId);
        result.skipped += 1;
        continue;
      }
      const digest = identitySignalDigest(signal);
      if (digest === claim.sentDigest) {
        await release(claim, options.ownerId, derived.recheckAt, { attempts: 0 });
        result.skipped += 1;
        continue;
      }
      if (signal.outsideEea) {
        // Written ahead of the send: an answer lost after CrowdSource stored it
        // must still be taken back later. The digest goes, so that a return to
        // what was last acknowledged is sent rather than assumed.
        const held = await db
          .update(outbox)
          .set({ reportedOutside: true, sentDigest: null })
          .where(and(eq(outbox.userId, claim.userId), eq(outbox.claimedBy, options.ownerId)))
          .returning({ userId: outbox.userId });
        if (held.length === 0) continue;
      }
      await send(claim.userId, signal);
      result.sent += 1;
      if (signal.outsideEea) {
        await release(claim, options.ownerId, derived.recheckAt, {
          attempts: 0,
          sentDigest: digest,
          lastStatus: null,
        });
      } else {
        await db
          .update(outbox)
          .set({ reportedOutside: false, sentDigest: null })
          .where(and(eq(outbox.userId, claim.userId), eq(outbox.claimedBy, options.ownerId)));
        await forget(claim, options.ownerId);
      }
    } catch (error) {
      const { status, refusedForRegion } = describeSendFailure(error);
      if (refusedForRegion) {
        await release(claim, options.ownerId, null, { attempts: 0, lastStatus: status });
        result.refused += 1;
        continue;
      }
      const attempts = claim.attempts + 1;
      await release(
        claim,
        options.ownerId,
        new Date(now().getTime() + identitySignalBackoffMs(attempts)),
        { attempts, lastStatus: status },
      );
      result.failed += 1;
      const key = status === null ? 'other' : String(status);
      result.failures[key] = (result.failures[key] ?? 0) + 1;
    }
  }

  if (result.failed > 0 || result.refused > 0)
    logger.warn('[IdentitySignals] some signals were not accepted', {
      claimed: result.claimed,
      sent: result.sent,
      refused: result.refused,
      failed: result.failed,
      failures: result.failures,
    });
  return result;
}

const WORKER_OWNER_ID = `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;
let timer: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;

async function tick(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;
  try {
    await runIdentitySignalBatch({ ownerId: WORKER_OWNER_ID });
  } catch (error) {
    // A failed query's message carries its parameters, account ids among them.
    logBackgroundFailure(
      '[IdentitySignals] Batch failed',
      isDatabaseReadOnlyError(error) ? error : new Error('identity signal batch failed'),
      { sqlState: sqlStateOf(error) },
    );
  } finally {
    tickInFlight = false;
  }
}

/**
 * Runs wherever the process has a workload identity to send with. A laptop or CI
 * has none: marks accumulate there and nothing is sent.
 */
export function startIdentitySignalWorker(): boolean {
  if (timer) return true;
  if (!canAttestWorkloadIdentity()) return false;
  timer = setInterval(() => void tick(), POLL_INTERVAL_MS);
  timer.unref?.();
  void tick();
  logger.info('[IdentitySignals] Worker started');
  return true;
}

export function stopIdentitySignalWorker(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
