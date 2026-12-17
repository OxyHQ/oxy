/**
 * Applicant-requested review of an aid denial (ADR 0072).
 *
 * The applicant asks from Commons and consents; Oxy sends a blind jury the
 * denial reason, the rules applied and the activity the applicant chose, acting
 * for the applicant (ADR 0066). A jury's answer changes no decision: an
 * overturned denial waits for an Oxy staff person.
 *
 * Nothing here reads ethos, civic standing or vouches, and nothing here
 * may: they never decide who receives aid (EU AI Act art. 5; GDPR art. 22).
 */
import { and, eq, isNotNull, lte, notExists } from '@oxy.so/db/drizzle';
import { alias } from '@oxy.so/db/drizzle/pg-core';
import {
  AID_CASE_DATA_RETENTION_DAYS,
  AID_REVIEW_CONSENT_VERSION,
  type AidJuryDecision,
  type AidReview,
  type RequestAidReviewInput,
  type StaffAidReviewList,
} from '@oxy.so/contracts';
import { isUniqueViolation } from '@oxy.so/db';
import { getDb } from '../config/postgres';
import { aidDecisions } from '../db/schema/aidDecisions';
import { aidReviews } from '../db/schema/aidReviews';
import { users } from '../db/schema/users';
import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '../utils/error';
import { logger } from '../utils/logger';
import { namesPerson } from '../utils/namesPerson';
import {
  aidReviewGateway,
  describeGatewayFailure,
  type AidReviewGateway,
  type RemoteAidReview,
} from './aidReviewGateway';

type AidReviewRow = typeof aidReviews.$inferSelect;

const DAY_MS = 24 * 60 * 60 * 1000;
/** How often an open case is asked about when nobody is looking. */
export const AID_REVIEW_POLL_MS = 30 * 60 * 1000;
/** How soon an undelivered request is sent again. */
export const AID_REVIEW_RESEND_MS = 5 * 60 * 1000;
/** A screen that is open may ask this often. */
const ON_DEMAND_SYNC_MS = 60 * 1000;

function toAidReview(row: AidReviewRow): AidReview {
  return {
    id: row.id,
    decisionId: row.decisionId,
    status: row.status,
    round: row.round,
    requestedAt: row.consentedAt.toISOString(),
    activity: row.activity,
    jury: row.jury,
    appealableUntil:
      row.appealableUntil && row.appealableUntil > new Date()
        ? row.appealableUntil.toISOString()
        : null,
    dataDeletedAt: row.dataDeletedAt?.toISOString() ?? null,
  };
}

async function rowFor(accountId: string, decisionId: string): Promise<AidReviewRow | undefined> {
  const [row] = await getDb()
    .select()
    .from(aidReviews)
    .where(and(eq(aidReviews.decisionId, decisionId), eq(aidReviews.applicantAccountId, accountId)))
    .limit(1);
  return row;
}

/** The applicant's own decision, with what a jury would be shown of it. */
async function ownDecision(accountId: string, decisionId: string) {
  const db = getDb();
  const [decision] = await db
    .select({
      id: aidDecisions.id,
      outcome: aidDecisions.outcome,
      reason: aidDecisions.reason,
      rules: aidDecisions.rules,
      language: aidDecisions.language,
    })
    .from(aidDecisions)
    .where(and(eq(aidDecisions.id, decisionId), eq(aidDecisions.applicantAccountId, accountId)))
    .limit(1);
  if (!decision) throw new NotFoundError('Aid decision not found');
  const [replacement] = await db
    .select({ id: aidDecisions.id })
    .from(aidDecisions)
    .where(eq(aidDecisions.supersedesDecisionId, decisionId))
    .limit(1);
  return { ...decision, superseded: Boolean(replacement) };
}

/** The applicant's texts are read by the jury, so they must not name them. */
async function assertNamesNobody(accountId: string, texts: readonly string[]): Promise<void> {
  const [account] = await getDb()
    .select({
      username: users.username,
      nameFirst: users.nameFirst,
      nameLast: users.nameLast,
      nameDisplay: users.nameDisplay,
    })
    .from(users)
    .where(eq(users.id, accountId))
    .limit(1);
  if (account && texts.some((t) => namesPerson(t, account))) {
    throw new ValidationError(
      'Leave your name and username out: the jury must not know who you are.',
    );
  }
}

/** Write what the jury service says about a case onto its row. */
async function apply(row: AidReviewRow, remote: RemoteAidReview, now: Date): Promise<AidReviewRow> {
  let jury = row.jury;
  if (remote.decision) {
    const decision: AidJuryDecision = {
      round: remote.decision.round,
      outcome: remote.decision.outcome,
      panelSize: remote.decision.panelSize,
      agreeingVotes: remote.decision.agreeingVotes,
      criteria: row.dataDeletedAt ? [] : remote.decision.criteria,
      decidedAt: remote.decision.decidedAt,
    };
    jury = [...jury.filter((entry) => entry.round !== decision.round), decision].sort(
      (a, b) => a.round - b.round,
    );
  }
  const decidedAt = remote.status === 'decided' ? remote.decision?.decidedAt : undefined;
  const [updated] = await getDb()
    .update(aidReviews)
    .set({
      remoteReviewId: remote.id,
      status: remote.status,
      round: remote.round,
      jury,
      appealableUntil: remote.appealableUntil ? new Date(remote.appealableUntil) : null,
      syncAfter:
        remote.status === 'in_review' ? new Date(now.getTime() + AID_REVIEW_POLL_MS) : null,
      deleteDataAfter: decidedAt
        ? new Date(Date.parse(decidedAt) + AID_CASE_DATA_RETENTION_DAYS * DAY_MS)
        : null,
      updatedAt: now,
    })
    .where(eq(aidReviews.id, row.id))
    .returning();
  return updated ?? row;
}

/** Hand a consented request to the jury service. Safe to repeat. */
export async function sendAidReview(
  row: AidReviewRow,
  gateway: AidReviewGateway = aidReviewGateway,
  now: Date = new Date(),
): Promise<AidReviewRow> {
  const decision = await ownDecision(row.applicantAccountId, row.decisionId);
  const remote = await gateway.open(row.applicantAccountId, {
    externalReviewId: row.id,
    language: decision.language,
    reason: decision.reason,
    rules: decision.rules.map((rule) => ({ id: rule.id, text: rule.text })),
    activity: row.activity ?? [],
  });
  return apply(row, remote, now);
}

/** Ask the jury service where an open case stands. */
export async function syncAidReview(
  row: AidReviewRow,
  gateway: AidReviewGateway = aidReviewGateway,
  now: Date = new Date(),
): Promise<AidReviewRow> {
  if (row.status === 'sending') return sendAidReview(row, gateway, now);
  if (!row.remoteReviewId) return row;
  return apply(row, await gateway.get(row.applicantAccountId, row.remoteReviewId), now);
}

function logGatewayFailure(action: string, error: unknown): void {
  logger.warn('Aid review: the jury service did not answer', {
    action,
    ...describeGatewayFailure(error),
  });
}

/** The review of one of the applicant's decisions, or null. */
export async function readAidReview(
  accountId: string,
  decisionId: string,
  gateway: AidReviewGateway = aidReviewGateway,
): Promise<AidReview | null> {
  await ownDecision(accountId, decisionId);
  let row = await rowFor(accountId, decisionId);
  if (!row) return null;
  if (row.status === 'in_review' && Date.now() - row.updatedAt.getTime() >= ON_DEMAND_SYNC_MS) {
    try {
      row = await syncAidReview(row, gateway);
    } catch (error) {
      // The stored state is still true as far as it goes; the worker asks again.
      logGatewayFailure('read', error);
    }
  }
  return toAidReview(row);
}

/**
 * Record the applicant's consent and send the case. Asking again returns the
 * same review; one that never arrived is sent again with what was consented to.
 */
export async function requestAidReview(
  accountId: string,
  decisionId: string,
  input: RequestAidReviewInput,
  gateway: AidReviewGateway = aidReviewGateway,
): Promise<AidReview> {
  const decision = await ownDecision(accountId, decisionId);
  let row = await rowFor(accountId, decisionId);
  if (!row) {
    if (decision.outcome !== 'denied') {
      throw new ConflictError('Only a denial can be reviewed.');
    }
    if (decision.superseded) {
      throw new ConflictError('A later decision replaced this one.');
    }
    await assertNamesNobody(accountId, input.activity);
    const now = new Date();
    try {
      [row] = await getDb()
        .insert(aidReviews)
        .values({
          decisionId,
          applicantAccountId: accountId,
          consentVersion: AID_REVIEW_CONSENT_VERSION,
          consentedAt: now,
          activity: input.activity,
          syncAfter: new Date(now.getTime() + AID_REVIEW_RESEND_MS),
        })
        .returning();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      row = await rowFor(accountId, decisionId);
    }
  }
  if (!row) throw new ConflictError('The review could not be recorded. Try again.');
  if (row.status !== 'sending') return toAidReview(row);
  try {
    return toAidReview(await sendAidReview(row, gateway));
  } catch (error) {
    logGatewayFailure('open', error);
    throw new ServiceUnavailableError(
      'Your request is saved but has not reached the jury yet. It will be sent again.',
    );
  }
}

/** The applicant's appeal to a new jury: once, while the window is open. */
export async function appealAidReview(
  accountId: string,
  decisionId: string,
  statement: string | undefined,
  gateway: AidReviewGateway = aidReviewGateway,
): Promise<AidReview> {
  const decision = await ownDecision(accountId, decisionId);
  const row = await rowFor(accountId, decisionId);
  if (!row?.remoteReviewId) throw new NotFoundError('There is no review of this decision.');
  // Appealed already: a retry answers with where it stands.
  if (row.round > 1) return toAidReview(row);
  const latest = row.jury.at(-1);
  if (
    decision.superseded ||
    row.status !== 'decided' ||
    latest?.outcome === 'denial_overturned' ||
    !row.appealableUntil ||
    row.appealableUntil <= new Date()
  ) {
    throw new ConflictError('This decision cannot be appealed.');
  }
  if (statement) await assertNamesNobody(accountId, [statement]);
  let remote: RemoteAidReview;
  try {
    remote = await gateway.appeal(accountId, row.remoteReviewId, statement);
  } catch (error) {
    logGatewayFailure('appeal', error);
    throw new ServiceUnavailableError('The appeal could not be sent. Try again.');
  }
  return toAidReview(await apply(row, remote, new Date()));
}

/**
 * Overturned denials no staff person has acted on: those whose decision no
 * later decision has replaced.
 */
export async function listAidReviewsAwaitingStaff(): Promise<StaffAidReviewList['reviews']> {
  const db = getDb();
  const replacement = alias(aidDecisions, 'replacement');
  const rows = await db
    .select()
    .from(aidReviews)
    .where(
      and(
        eq(aidReviews.status, 'decided'),
        notExists(
          db
            .select({ id: replacement.id })
            .from(replacement)
            .where(eq(replacement.supersedesDecisionId, aidReviews.decisionId)),
        ),
      ),
    )
    .orderBy(aidReviews.updatedAt);
  return rows
    .filter((row) => row.jury.at(-1)?.outcome === 'denial_overturned')
    .map((row) => ({ ...toAidReview(row), applicantAccountId: row.applicantAccountId }));
}

/**
 * Clear the case data of reviews whose final decision is 30 days old: what the
 * applicant included and the jury's findings. A request never delivered in 30
 * days goes too. Returns how many reviews lost data.
 */
export async function deleteExpiredAidCaseData(now: Date = new Date()): Promise<number> {
  const db = getDb();
  // A request that never reached a jury in that long is dropped whole.
  const dropped = await db
    .delete(aidReviews)
    .where(
      and(
        eq(aidReviews.status, 'sending'),
        lte(
          aidReviews.consentedAt,
          new Date(now.getTime() - AID_CASE_DATA_RETENTION_DAYS * DAY_MS),
        ),
      ),
    )
    .returning({ id: aidReviews.id });
  const due = await db
    .select({ id: aidReviews.id, jury: aidReviews.jury })
    .from(aidReviews)
    .where(and(isNotNull(aidReviews.deleteDataAfter), lte(aidReviews.deleteDataAfter, now)))
    .limit(200);
  for (const row of due) {
    await db
      .update(aidReviews)
      .set({
        activity: null,
        jury: row.jury.map((entry) => ({ ...entry, criteria: [] })),
        appealableUntil: null,
        deleteDataAfter: null,
        dataDeletedAt: now,
        updatedAt: now,
      })
      .where(and(eq(aidReviews.id, row.id), isNotNull(aidReviews.deleteDataAfter)));
  }
  return dropped.length + due.length;
}
