/**
 * Moves aid reviews on when nobody is looking: sends a consented request that
 * never arrived, asks about open cases, and clears case data 30 days after the
 * final decision. Logs carry counts and statuses only.
 */
import { canAttestWorkloadIdentity } from '@oxy.so/core/server';
import { and, asc, eq, inArray, isNotNull, lte } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { aidReviews } from '../db/schema/aidReviews';
import { logBackgroundFailure } from '../utils/databaseReadOnly';
import { logger } from '../utils/logger';
import {
  aidReviewGateway,
  describeGatewayFailure,
  type AidReviewGateway,
} from './aidReviewGateway';
import {
  AID_REVIEW_POLL_MS,
  AID_REVIEW_RESEND_MS,
  deleteExpiredAidCaseData,
  syncAidReview,
} from './aidReviews.service';

const BATCH_SIZE = 25;
const INTERVAL_MS = 60 * 1000;

export async function runAidReviewBatch(
  gateway: AidReviewGateway = aidReviewGateway,
  now: Date = new Date(),
): Promise<{ claimed: number; failed: number; cleared: number }> {
  const db = getDb();
  const due = await db
    .select({ id: aidReviews.id, status: aidReviews.status, syncAfter: aidReviews.syncAfter })
    .from(aidReviews)
    .where(and(isNotNull(aidReviews.syncAfter), lte(aidReviews.syncAfter, now)))
    .orderBy(asc(aidReviews.syncAfter))
    .limit(BATCH_SIZE);
  let claimed = 0;
  let failed = 0;
  for (const candidate of due) {
    const wait = candidate.status === 'sending' ? AID_REVIEW_RESEND_MS : AID_REVIEW_POLL_MS;
    // The claim: whoever moves `syncAfter` forward does the work.
    const [row] = await db
      .update(aidReviews)
      .set({ syncAfter: new Date(now.getTime() + wait) })
      .where(
        and(
          eq(aidReviews.id, candidate.id),
          inArray(aidReviews.status, ['sending', 'in_review']),
          lte(aidReviews.syncAfter, now),
        ),
      )
      .returning();
    if (!row) continue;
    claimed += 1;
    try {
      await syncAidReview(row, gateway, now);
    } catch (error) {
      failed += 1;
      logger.warn('Aid review sync failed', describeGatewayFailure(error));
    }
  }
  return { claimed, failed, cleared: await deleteExpiredAidCaseData(now) };
}

let timer: NodeJS.Timeout | undefined;
let running = false;

export function startAidReviewWorker(): void {
  // Without a workload identity there is nobody to call CrowdSource as.
  if (timer || !canAttestWorkloadIdentity()) return;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    runAidReviewBatch()
      .catch((error: unknown) => logBackgroundFailure('Aid review worker failed', error))
      .finally(() => {
        running = false;
      });
  }, INTERVAL_MS);
  timer.unref();
}

export function stopAidReviewWorker(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}
