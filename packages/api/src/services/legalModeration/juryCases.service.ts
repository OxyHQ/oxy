/**
 * The jury cases Oxy opens for its own decisions (`moderation_jury_cases`) and what their
 * verdicts change — docs/moderation/legal-flows-design.md §3.3 and §3.6.
 *
 * THE RULE: a verdict never decides when content comes back. For a DMCA counter-notice that is
 * the statute's (`counterNoticeClock.ts`): ten business days, sooner for nobody, later only on
 * proof of suit. A verdict decides what is Oxy's own to decide:
 *
 *   - `no_violation` (the owner is right): the copyright strike is reversed, and an appealed
 *     account limitation is lifted;
 *   - `violation` (the notice is right): the strike is confirmed, the claimant is told, the
 *     limitation stands — and content that already came back on its date STAYS up;
 *   - anything else: nothing changes beyond telling the person it was inconclusive.
 *
 * The sweep opens a case (`sending`, retried with backoff — the jury side is idempotent on the
 * case id), then reads it every 15 minutes until it decides. CrowdSource being unreachable
 * delays a strike's fate (it defaults after its grace) and nothing else.
 */

import { and, asc, eq, inArray, isNotNull, lte } from '@oxy.so/db/drizzle';
import { getDb, type Transaction } from '../../config/postgres';
import {
  accountLimitations,
  contentClaimClaimants,
  contentClaimCounterNotices,
  contentClaims,
  moderationJuryCases,
  type ModerationJuryCaseRow,
  statementsOfReasons,
} from '../../db/schema';
import { logger } from '../../utils/logger';
import { openSecret, sealSecret } from '../../utils/secretBox';
import { applyRepeatInfringerPolicy, resolveStrike } from '../dmca/strikes.service';
import { appendEvent } from '../contentClaims/contentClaim.service';
import {
  openCounterNotice,
  claimantNotExpired,
  counterNoticeNotExpired,
} from '../contentClaims/contentClaim.service';
import { tellOwner } from '../contentClaims/counterNoticeClock';
import {
  crowdSourceDisputeGateway,
  describeDisputeFailure,
  DISPUTE_TEXT_MAX,
  type DisputeGateway,
  type DisputeSubmission,
} from './crowdSourceDisputeGateway';
import { queueModerationMail } from './moderationMail.service';
import { appendStatementEvent } from './statementOfReasons.service';
import { truncate } from './statementText';

/** How often an open case is read. */
export const JURY_POLL_MS = 15 * 60 * 1000;
const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
/** After this many failed sends the case is given up on (about three days of retries). */
export const JURY_MAX_SEND_ATTEMPTS = 25;
const BATCH_SIZE = 25;

export function juryBackoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.min(Math.max(attempts - 1, 0), 20), MAX_BACKOFF_MS);
}

export interface OpenJuryCaseInput {
  kind: 'copyright_counter_notice' | 'statement_appeal';
  subjectUserId: string;
  claimId?: string;
  counterNoticeId?: string;
  statementId?: string;
  /** The person's own words for an appeal. */
  appealText?: string;
  now: Date;
}

/** Record a case to send, in the caller's transaction. The sweep sends it. */
export async function openJuryCase(tx: Transaction, input: OpenJuryCaseInput): Promise<string> {
  const [row] = await tx
    .insert(moderationJuryCases)
    .values({
      kind: input.kind,
      subjectUserId: input.subjectUserId,
      claimId: input.claimId ?? null,
      counterNoticeId: input.counterNoticeId ?? null,
      statementId: input.statementId ?? null,
      appealCiphertext: null,
      syncAfter: input.now,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .returning({ id: moderationJuryCases.id });
  if (!row) throw new Error('jury case insert returned no row');
  if (input.appealText) {
    await tx
      .update(moderationJuryCases)
      .set({ appealCiphertext: sealSecret(input.appealText, `jury-case|${row.id}|appeal`) })
      .where(eq(moderationJuryCases.id, row.id));
  }
  return row.id;
}

/** The case as a jury will read it. No name, address, email or account id goes in it. */
async function compose(row: ModerationJuryCaseRow): Promise<DisputeSubmission> {
  const db = getDb();
  if (row.kind === 'copyright_counter_notice' && row.claimId && row.counterNoticeId) {
    const [claimant] = await db
      .select()
      .from(contentClaimClaimants)
      .where(and(eq(contentClaimClaimants.claimId, row.claimId), claimantNotExpired()))
      .limit(1);
    const [notice] = await db
      .select()
      .from(contentClaimCounterNotices)
      .where(and(eq(contentClaimCounterNotices.id, row.counterNoticeId), counterNoticeNotExpired()))
      .limit(1);
    if (!claimant || !notice) throw new Error('The statements were erased; nothing to send');
    const work = openSecret(
      claimant.descriptionCiphertext,
      `content-claim|${row.claimId}|description`,
    );
    const material = openCounterNotice(
      notice.id,
      'materialDescription',
      notice.materialDescriptionCiphertext,
    );
    const explanation = openCounterNotice(notice.id, 'explanation', notice.explanationCiphertext);
    return {
      externalId: row.id,
      subjectType: 'custom.oxy.copyright_dispute',
      text: truncate(
        `A rights holder says material posted on an Oxy service infringes their copyright.\n\nThe work, as the rights holder describes it:\n${work}\n\nThe material, as the person who posted it describes it:\n${material}\n\nWhy the person who posted it says it was removed by mistake:\n${explanation}`,
        DISPUTE_TEXT_MAX,
      ),
      question:
        'Does the posted material infringe the work the rights holder describes (a violation), or was it removed by mistake (no violation)?',
    };
  }
  if (row.kind === 'statement_appeal' && row.statementId) {
    const [statement] = await db
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.id, row.statementId))
      .limit(1);
    if (!statement) throw new Error('The statement is gone');
    const own = row.appealCiphertext
      ? openSecret(row.appealCiphertext, `jury-case|${row.id}|appeal`)
      : 'The person gave no further explanation.';
    return {
      externalId: row.id,
      subjectType: 'custom.oxy.account_limitation',
      text: truncate(
        `An Oxy account was limited. What happened (${statement.restrictionType}):\n${statement.facts}\n\nThe ground: ${statement.groundCode}.\n\nThe person's appeal:\n${own}`,
        DISPUTE_TEXT_MAX,
      ),
      question:
        'Was the limitation justified by the facts above (a violation), or should it be lifted (no violation)?',
    };
  }
  throw new Error('A jury case without anything to be about');
}

/** Tell the claimant what a jury found (their address is opened from the sealed statement). */
async function tellClaimant(
  tx: Transaction,
  claimId: string,
  caseId: string,
  outcome: 'violation' | 'no_violation' | 'inconclusive',
): Promise<void> {
  const [claim] = await tx
    .select()
    .from(contentClaims)
    .where(eq(contentClaims.id, claimId))
    .limit(1);
  const [claimant] = await tx
    .select()
    .from(contentClaimClaimants)
    .where(and(eq(contentClaimClaimants.claimId, claimId), claimantNotExpired()))
    .limit(1);
  if (!claim || !claimant) return;
  const email = openSecret(claimant.emailCiphertext, `content-claim|${claimId}|email`);
  const found =
    outcome === 'violation'
      ? 'A jury of reviewers found that the material infringes the work you described. Oxy restores material 10 to 14 business days after a counter-notice unless you have started a court action; the jury’s finding does not change that, and it counts against the account that posted it.'
      : outcome === 'no_violation'
        ? 'A jury of reviewers found that the material did not infringe the work you described. The statutory dates are unchanged: the material is restored 10 to 14 business days after the counter-notice unless you have started a court action.'
        : 'A jury of reviewers could not reach a finding. The statutory dates are unchanged.';
  await queueModerationMail(tx, {
    purpose: 'dmca_claimant_update',
    subject: `Update on your copyright notice ${claim.reference}`,
    paragraphs: ['Hi,', found, `Reference: ${claim.reference}.`],
    subjectType: 'content_claim',
    subjectRefId: caseId,
    toAddress: email,
  });
}

/** Apply what a jury decided. Idempotent: it only runs on the transition to `decided`. */
async function applyOutcome(
  row: ModerationJuryCaseRow,
  outcome: 'violation' | 'no_violation' | 'inconclusive',
  now: Date,
): Promise<void> {
  const owner = row.subjectUserId;
  const claimId = row.claimId;
  const toNotify: (() => Promise<unknown>)[] = [];
  await getDb().transaction(async (tx) => {
    if (row.kind === 'copyright_counter_notice' && claimId) {
      if (outcome === 'violation') {
        await resolveStrike(tx, {
          claimId,
          userId: owner,
          resolution: { status: 'confirmed', reason: 'jury_violation' },
          now,
        });
      } else if (outcome === 'no_violation') {
        await resolveStrike(tx, {
          claimId,
          userId: owner,
          resolution: { status: 'reversed', reason: 'jury_no_violation' },
          now,
        });
      }
      await appendEvent(tx, {
        claimId,
        action: 'jury_decided',
        actorUserId: null,
        details: { juryCaseId: row.id, outcome },
      });
      await tellClaimant(tx, claimId, row.id, outcome);
      toNotify.push(() =>
        tellOwner(claimId, owner, `jury:${row.id}`, {
          type: 'contest_decided',
          outcome:
            outcome === 'violation'
              ? 'upheld'
              : outcome === 'no_violation'
                ? 'overturned'
                : 'inconclusive',
          factsSummary:
            outcome === 'violation'
              ? 'A jury of reviewers found the claim justified. It counts as a confirmed copyright claim against your account.'
              : outcome === 'no_violation'
                ? 'A jury of reviewers found for you. The claim does not count against your account.'
                : 'A jury of reviewers could not reach a finding.',
        }),
      );
    }
    if (row.kind === 'statement_appeal' && row.statementId) {
      const statementId = row.statementId;
      if (outcome === 'no_violation') {
        await tx
          .update(accountLimitations)
          .set({ liftedAt: now })
          .where(
            and(
              eq(accountLimitations.statementId, statementId),
              eq(accountLimitations.userId, owner),
            ),
          );
      }
      toNotify.push(async () => {
        await appendStatementEvent(
          statementId,
          {
            idempotencyKey: `jury:${row.id}`,
            type: 'contest_decided',
            data: {
              outcome:
                outcome === 'no_violation'
                  ? 'overturned'
                  : outcome === 'violation'
                    ? 'upheld'
                    : 'inconclusive',
              factsSummary:
                outcome === 'no_violation'
                  ? 'A jury of reviewers found the limitation was not justified and it was lifted.'
                  : outcome === 'violation'
                    ? 'A jury of reviewers found the limitation justified.'
                    : 'A jury of reviewers could not reach a finding.',
            },
          },
          { applicationId: null },
        );
        if (outcome === 'no_violation') {
          await appendStatementEvent(
            statementId,
            { idempotencyKey: `jury-lifted:${row.id}`, type: 'restriction_lifted', data: {} },
            { applicationId: null },
          );
        }
      });
    }
  });
  for (const tell of toNotify) await tell();
  if (row.kind === 'copyright_counter_notice' && outcome === 'violation') {
    await applyRepeatInfringerPolicy(owner, now);
  }
}

/**
 * One sweep: send what is `sending`, read what is `in_review`. Each row is claimed by moving its
 * `sync_after` forward in one conditional write, so two replicas never work the same row.
 */
export async function runJuryCaseBatch(
  gateway: DisputeGateway = crowdSourceDisputeGateway,
  now: Date = new Date(),
): Promise<{ claimed: number; decided: number; failed: number }> {
  const db = getDb();
  const due = await db
    .select({ id: moderationJuryCases.id })
    .from(moderationJuryCases)
    .where(
      and(
        isNotNull(moderationJuryCases.syncAfter),
        lte(moderationJuryCases.syncAfter, now),
        inArray(moderationJuryCases.status, ['sending', 'in_review']),
      ),
    )
    .orderBy(asc(moderationJuryCases.syncAfter))
    .limit(BATCH_SIZE);
  const result = { claimed: 0, decided: 0, failed: 0 };
  for (const candidate of due) {
    const [row] = await db
      .update(moderationJuryCases)
      .set({ syncAfter: new Date(now.getTime() + JURY_POLL_MS), updatedAt: now })
      .where(
        and(
          eq(moderationJuryCases.id, candidate.id),
          lte(moderationJuryCases.syncAfter, now),
          inArray(moderationJuryCases.status, ['sending', 'in_review']),
        ),
      )
      .returning();
    if (!row) continue;
    result.claimed += 1;
    try {
      if (row.status === 'sending') {
        const remote = await gateway.open(await compose(row));
        await db
          .update(moderationJuryCases)
          .set({ status: 'in_review', remoteCaseId: remote.id, attempts: 0, updatedAt: now })
          .where(eq(moderationJuryCases.id, row.id));
        continue;
      }
      if (!row.remoteCaseId) throw new Error('An open jury case without its remote id');
      const remote = await gateway.get(row.remoteCaseId);
      if (remote.status !== 'decided' || !remote.outcome) continue;
      const decided = await db
        .update(moderationJuryCases)
        .set({
          status: 'decided',
          outcome: remote.outcome,
          decidedAt: now,
          syncAfter: null,
          updatedAt: now,
        })
        .where(and(eq(moderationJuryCases.id, row.id), eq(moderationJuryCases.status, 'in_review')))
        .returning();
      if (decided.length === 1) {
        await applyOutcome(row, remote.outcome, now);
        result.decided += 1;
      }
    } catch (error) {
      result.failed += 1;
      const attempts = row.attempts + 1;
      const giveUp = row.status === 'sending' && attempts >= JURY_MAX_SEND_ATTEMPTS;
      await db
        .update(moderationJuryCases)
        .set({
          attempts,
          updatedAt: now,
          status: giveUp ? 'failed' : row.status,
          syncAfter: giveUp ? null : new Date(now.getTime() + juryBackoffMs(attempts)),
        })
        .where(eq(moderationJuryCases.id, row.id));
      logger.warn('[JuryCases] Sync failed', {
        juryCaseId: row.id,
        kind: row.kind,
        attempts,
        giveUp,
        ...describeDisputeFailure(error),
      });
    }
  }
  return result;
}
