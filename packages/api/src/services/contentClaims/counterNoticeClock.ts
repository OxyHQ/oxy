/**
 * The statutory clock of a DMCA counter-notice (17 U.S.C. § 512(g)(2)(C)) and the
 * claimant's proof of suit — docs/moderation/legal-flows-design.md §3.2–3.3.
 *
 * When an owner's counter-notice reaches an AUTOMATED copyright claim:
 *
 *  - it is forwarded to the claimant at once (the existing `claim_counter_notice_copy`
 *    email, which now also carries the proof-of-suit link);
 *  - it gets two dates: `reinstate_at`, ten business days after receipt, when the owner's
 *    content is restored; `reinstate_by`, fourteen, the latest it may stay down without a suit;
 *  - the sweep restores it at `reinstate_at` with ONE conditional write on
 *    `resolution = 'pending'`, so it happens once however many replicas tick;
 *  - unless the claimant proves a court action first (`POST /content-claims/proof-of-suit`,
 *    authenticated by a token only their copy carries): then the content stays down.
 *
 * A jury's verdict never moves these dates (`juryCases.service.ts`).
 */

import crypto from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, isNull, lte, ne, sql } from '@oxy.so/db/drizzle';
import {
  DMCA_ERROR_CODES,
  DMCA_RESTORE_MAX_BUSINESS_DAYS,
  DMCA_RESTORE_MIN_BUSINESS_DAYS,
  PROOF_OF_SUIT_PAGE_URL,
  type ProofOfSuit,
} from '@oxy.so/contracts';
import { getDb, type Transaction } from '../../config/postgres';
import {
  blockedContentHashes,
  contentClaimCounterNotices,
  contentClaimSuitNotices,
  contentClaimTargets,
  contentClaims,
  files,
  moderationDirectives,
  statementsOfReasons,
} from '../../db/schema';
import { ApiError, NotFoundError } from '../../utils/error';
import { logger } from '../../utils/logger';
import { SERVER_KEY_LABELS, derivedServerKey } from '../../utils/serverKey';
import { sealSecret } from '../../utils/secretBox';
import { assetService } from '../assetServiceSingleton';
import { businessDaysAfter } from '../dmca/businessDays';
import fileCache from '../../utils/fileCache';
import { applyRepeatInfringerPolicy, resolveStrike } from '../dmca/strikes.service';
import { recordFileEvents } from '../fileEvents.service';
import { findFilesByIds } from '../fileRepository';
import { issueDirective } from '../legalModeration/moderationDirectives.service';
import { appendStatementEvent } from '../legalModeration/statementOfReasons.service';
import {
  appendEvent,
  lockClaim,
  lockContentHashes,
  queueNotifications,
  transition,
} from './contentClaim.service';

// ---------------------------------------------------------------------------
// The dates and the claimant's token
// ---------------------------------------------------------------------------

/** When a counter-notice received at `receivedAt` restores its content, and the latest it may stay down. */
export function statutoryDates(receivedAt: Date): { reinstateAt: Date; reinstateBy: Date } {
  return {
    reinstateAt: businessDaysAfter(receivedAt, DMCA_RESTORE_MIN_BUSINESS_DAYS),
    reinstateBy: businessDaysAfter(receivedAt, DMCA_RESTORE_MAX_BUSINESS_DAYS),
  };
}

function tokenMac(claimId: string, noticeId: string): string {
  return crypto
    .createHmac('sha256', derivedServerKey(SERVER_KEY_LABELS.contentClaimProofOfSuit))
    .update(`${claimId}.${noticeId}`)
    .digest('base64url');
}

/** The token the claimant's copy of one counter-notice carries. Deterministic, so nothing is stored. */
export function proofOfSuitToken(claimId: string, noticeId: string): string {
  return tokenMac(claimId, noticeId);
}

/** Whether `token` is the one minted for this claim and notice (constant time). */
export function verifyProofOfSuitToken(claimId: string, noticeId: string, token: string): boolean {
  const expected = Buffer.from(tokenMac(claimId, noticeId));
  const given = Buffer.from(token);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** The proof-of-suit form with the claim and the notice filled in. */
export function proofOfSuitUrl(reference: string, noticeId: string, token: string): string {
  const query = new URLSearchParams({ reference, notice: noticeId, token });
  return `${PROOF_OF_SUIT_PAGE_URL}?${query.toString()}`;
}

// ---------------------------------------------------------------------------
// Settling the claim once its notices are decided
// ---------------------------------------------------------------------------

/**
 * After a notice resolved: while another is pending the claim waits; once none is, it
 * is `reinstated` (nothing of it stays blocked), `upheld` (a suit was filed and blocks
 * stand) or back to `actioned` (blocks stand for owners who never disputed it, who may
 * still send a counter-notice).
 */
async function settleClaim(tx: Transaction, claimId: string, now: Date): Promise<void> {
  const claim = await lockClaim(tx, claimId);
  if (claim.state !== 'counter_noticed') return;
  const [pending] = await tx
    .select({ id: contentClaimCounterNotices.id })
    .from(contentClaimCounterNotices)
    .where(
      and(
        eq(contentClaimCounterNotices.claimId, claimId),
        eq(contentClaimCounterNotices.resolution, 'pending'),
      ),
    )
    .limit(1);
  if (pending) return;
  const [hashBlock] = await tx
    .select({ sha256: blockedContentHashes.sha256 })
    .from(blockedContentHashes)
    .where(eq(blockedContentHashes.claimId, claimId))
    .limit(1);
  const [pageBlock] = await tx
    .select({ id: contentClaimTargets.id })
    .from(contentClaimTargets)
    .where(
      and(
        eq(contentClaimTargets.claimId, claimId),
        eq(contentClaimTargets.resolution, 'app_resource'),
        isNotNull(contentClaimTargets.blockedAt),
        isNull(contentClaimTargets.unblockedAt),
      ),
    )
    .limit(1);
  const [suit] = await tx
    .select({ id: contentClaimCounterNotices.id })
    .from(contentClaimCounterNotices)
    .where(
      and(
        eq(contentClaimCounterNotices.claimId, claimId),
        eq(contentClaimCounterNotices.resolution, 'suit_filed'),
      ),
    )
    .limit(1);
  const blocksRemain = hashBlock !== undefined || pageBlock !== undefined;
  const to = !blocksRemain ? 'reinstated' : suit ? 'upheld' : 'actioned';
  await transition(tx, claim, ['counter_noticed'], to, 'settled', now);
}

// ---------------------------------------------------------------------------
// Reinstatement on the statutory date
// ---------------------------------------------------------------------------

/** Whether another directive still restricts this entity (a restore would lift theirs too). */
async function restrictedElsewhere(
  tx: Transaction,
  target: { applicationId: string; entityType: string; entityId: string },
  claimId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: moderationDirectives.id })
    .from(moderationDirectives)
    .where(
      and(
        eq(moderationDirectives.applicationId, target.applicationId),
        eq(moderationDirectives.entityType, target.entityType),
        eq(moderationDirectives.entityId, target.entityId),
        ne(moderationDirectives.action, 'restore'),
        ne(moderationDirectives.sourceId, claimId),
        sql`not exists (select 1 from moderation_directives r where r.supersedes_id = ${moderationDirectives.id})`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

export interface ReinstatementResult {
  filesRestored: number;
  pagesRestored: number;
}

/**
 * Restore the content of ONE counter-notice whose date has come. One conditional write
 * on `resolution = 'pending'` decides who does it, so a second replica or a second tick
 * finds nothing to do. Returns null when the notice was not due or already resolved.
 */
export async function reinstateCounterNotice(
  noticeId: string,
  now: Date = new Date(),
): Promise<ReinstatementResult | null> {
  const outcome = await getDb().transaction(async (tx) => {
    const [claimed] = await tx
      .update(contentClaimCounterNotices)
      .set({ resolution: 'reinstated', resolvedAt: now })
      .where(
        and(
          eq(contentClaimCounterNotices.id, noticeId),
          eq(contentClaimCounterNotices.resolution, 'pending'),
          isNotNull(contentClaimCounterNotices.reinstateAt),
          lte(contentClaimCounterNotices.reinstateAt, now),
        ),
      )
      .returning();
    if (!claimed) return null;
    const claim = await lockClaim(tx, claimed.claimId);

    // The owner's files: restored unless another claim blocks the same bytes.
    const noticeFiles = claimed.fileIds.length
      ? await tx
          .select({ id: files.id, sha256: files.sha256 })
          .from(files)
          .where(and(inArray(files.id, claimed.fileIds), eq(files.status, 'blocked')))
      : [];
    const hashes = [...new Set(noticeFiles.map((file) => file.sha256))].sort();
    await lockContentHashes(tx, hashes);
    const elsewhere = new Set(
      hashes.length
        ? (
            await tx
              .selectDistinct({ sha256: blockedContentHashes.sha256 })
              .from(blockedContentHashes)
              .where(
                and(
                  inArray(blockedContentHashes.sha256, hashes),
                  ne(blockedContentHashes.claimId, claim.id),
                ),
              )
          ).map((row) => row.sha256)
        : [],
    );
    const restorable = noticeFiles.filter((file) => !elsewhere.has(file.sha256)).map((f) => f.id);
    const restored = restorable.length
      ? await tx
          .update(files)
          .set({
            status: sql`case when ${files.trashedAt} is null then 'active' else 'trash' end`,
          })
          .where(and(inArray(files.id, restorable), eq(files.status, 'blocked')))
          .returning({ id: files.id, status: files.status })
      : [];
    await recordFileEvents(
      tx,
      'file.unblocked',
      restored.map((row) => row.id),
      { occurredAt: now },
    );
    // A hash leaves this claim's blocklist once no row of those bytes stays blocked.
    if (hashes.length > 0) {
      const stillHeld = new Set(
        (
          await tx
            .selectDistinct({ sha256: files.sha256 })
            .from(files)
            .where(and(inArray(files.sha256, hashes), eq(files.status, 'blocked')))
        ).map((row) => row.sha256),
      );
      const freed = hashes.filter((hash) => !stillHeld.has(hash));
      if (freed.length > 0) {
        await tx
          .delete(blockedContentHashes)
          .where(
            and(
              eq(blockedContentHashes.claimId, claim.id),
              inArray(blockedContentHashes.sha256, freed),
            ),
          );
        await tx
          .update(contentClaimTargets)
          .set({ unblockedAt: now })
          .where(
            and(
              eq(contentClaimTargets.claimId, claim.id),
              inArray(contentClaimTargets.sha256, freed),
              isNotNull(contentClaimTargets.blockedAt),
              isNull(contentClaimTargets.unblockedAt),
            ),
          );
      }
    }

    // The owner's pages: the application is told to restore them.
    const pages = claimed.targetIds.length
      ? await tx
          .select()
          .from(contentClaimTargets)
          .where(inArray(contentClaimTargets.id, claimed.targetIds))
      : [];
    let pagesRestored = 0;
    for (const page of pages) {
      if (page.unblockedAt) continue;
      if (page.applicationId && page.entityType && page.entityId && page.directiveId) {
        if (
          !(await restrictedElsewhere(
            tx,
            {
              applicationId: page.applicationId,
              entityType: page.entityType,
              entityId: page.entityId,
            },
            claim.id,
          ))
        ) {
          await issueDirective(tx, {
            applicationId: page.applicationId,
            action: 'restore',
            entityType: page.entityType,
            entityId: page.entityId,
            supersedesId: page.directiveId,
            sourceType: 'content_claim',
            sourceId: claim.id,
            effectiveAt: now,
          });
        }
      }
      await tx
        .update(contentClaimTargets)
        .set({ unblockedAt: now })
        .where(eq(contentClaimTargets.id, page.id));
      pagesRestored += 1;
    }

    await appendEvent(tx, {
      claimId: claim.id,
      action: 'reinstated_by_schedule',
      actorUserId: null,
      details: {
        counterNoticeId: claimed.id,
        filesRestored: restored.length,
        pagesRestored,
        reinstateAt: claimed.reinstateAt?.toISOString() ?? null,
      },
    });
    await queueNotifications(tx, claim.id, 'claim_reinstated', { claimant: true });
    await settleClaim(tx, claim.id, now);
    return {
      result: { filesRestored: restored.length, pagesRestored },
      allIds: restored.map((row) => row.id),
      activeIds: restored.filter((row) => row.status === 'active').map((row) => row.id),
      claimId: claim.id,
      userId: claimed.submittedByUserId,
    };
  });
  if (!outcome) return null;

  // Served again: back under `public/` for a public file.
  // Every task's cached copy of a restored row is stale; the active ones are also served again.
  for (const id of outcome.allIds) fileCache.invalidate(id);
  for (const file of await findFilesByIds(outcome.activeIds)) await assetService.enterServing(file);
  await tellOwner(outcome.claimId, outcome.userId, `reinstated:${noticeId}`, {
    type: 'restriction_lifted',
  });
  logger.info('[ContentClaims] Counter-notice reinstated on its date', {
    counterNoticeId: noticeId,
    ...outcome.result,
  });
  return outcome.result;
}

/** Statements this claim wrote for `userId`: tell them what happened next. Best effort, idempotent. */
export async function tellOwner(
  claimId: string,
  userId: string | null,
  key: string,
  event:
    | { type: 'restriction_lifted' }
    | { type: 'contest_opened' }
    | {
        type: 'contest_decided';
        outcome: 'upheld' | 'overturned' | 'inconclusive';
        factsSummary?: string;
      },
): Promise<void> {
  if (!userId) return;
  try {
    const statements = await getDb()
      .select({ id: statementsOfReasons.id })
      .from(statementsOfReasons)
      .where(
        and(
          eq(statementsOfReasons.sourceType, 'content_claim'),
          eq(statementsOfReasons.sourceId, claimId),
          eq(statementsOfReasons.subjectUserId, userId),
        ),
      );
    for (const statement of statements) {
      await appendStatementEvent(
        statement.id,
        {
          idempotencyKey: key,
          type: event.type,
          data:
            event.type === 'contest_decided'
              ? {
                  outcome: event.outcome,
                  ...(event.factsSummary ? { factsSummary: event.factsSummary } : {}),
                }
              : {},
        },
        { applicationId: null },
      );
    }
  } catch (error) {
    logger.warn('[ContentClaims] Could not tell the owner', {
      claimId,
      event: event.type,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** The sweep: restore every counter-notice whose date has come. Returns how many. */
export async function reinstateDueCounterNotices(now: Date, limit = 50): Promise<number> {
  const due = await getDb()
    .select({
      id: contentClaimCounterNotices.id,
      reinstateBy: contentClaimCounterNotices.reinstateBy,
    })
    .from(contentClaimCounterNotices)
    .where(
      and(
        eq(contentClaimCounterNotices.resolution, 'pending'),
        isNotNull(contentClaimCounterNotices.reinstateAt),
        lte(contentClaimCounterNotices.reinstateAt, now),
      ),
    )
    .orderBy(asc(contentClaimCounterNotices.reinstateAt))
    .limit(limit);
  let restored = 0;
  for (const notice of due) {
    try {
      if (await reinstateCounterNotice(notice.id, now)) restored += 1;
    } catch (error) {
      // The statutory latest date is the thing to watch: say so loudly when one is near.
      const late =
        notice.reinstateBy !== null &&
        notice.reinstateBy.getTime() - now.getTime() < 24 * 3_600_000;
      logger.error(
        late
          ? '[ContentClaims] STATUTORY DEADLINE AT RISK: a counter-notice could not be reinstated'
          : '[ContentClaims] A counter-notice could not be reinstated; the next tick retries',
        error instanceof Error ? error : new Error(String(error)),
        { counterNoticeId: notice.id },
      );
    }
  }
  return restored;
}

// ---------------------------------------------------------------------------
// Proof of suit
// ---------------------------------------------------------------------------

/**
 * The claimant's notice that they filed an action (§ 512(g)(2)(C)). Valid only before the
 * content is restored; then the content stays down and the owner is told. The token proves
 * it is the claimant's: it is only in their copy of the counter-notice.
 */
export async function submitProofOfSuit(
  input: ProofOfSuit,
  now: Date = new Date(),
): Promise<{ reference: string; state: string }> {
  const invalid = () =>
    new ApiError(
      400,
      'This proof of suit does not match a counter-notice.',
      DMCA_ERROR_CODES.proofOfSuitInvalid,
    );
  const [claim] = await getDb()
    .select()
    .from(contentClaims)
    .where(eq(contentClaims.reference, input.reference))
    .limit(1);
  if (!claim) throw invalid();
  if (!verifyProofOfSuitToken(claim.id, input.counterNoticeId, input.token)) throw invalid();

  const outcome = await getDb().transaction(async (tx) => {
    const locked = await lockClaim(tx, claim.id);
    const [notice] = await tx
      .select()
      .from(contentClaimCounterNotices)
      .where(
        and(
          eq(contentClaimCounterNotices.id, input.counterNoticeId),
          eq(contentClaimCounterNotices.claimId, claim.id),
        ),
      )
      .for('update')
      .limit(1);
    if (!notice) throw invalid();
    if (notice.resolution === 'suit_filed')
      return { replay: true, state: locked.state, userId: null };
    if (notice.resolution !== 'pending') {
      throw new ApiError(
        409,
        'The content was already restored. A new notice cannot remove it again; a court order can.',
        DMCA_ERROR_CODES.proofOfSuitTooLate,
      );
    }
    const seal = (field: string, value: string) =>
      sealSecret(value, `content-claim-suit|${notice.id}|${field}`);
    await tx.insert(contentClaimSuitNotices).values({
      claimId: claim.id,
      counterNoticeId: notice.id,
      courtCiphertext: seal('court', input.court),
      caseNumberCiphertext: seal('caseNumber', input.caseNumber),
      filedOn: input.filedOn,
      signatureCiphertext: seal('signature', input.signature),
      createdAt: now,
    });
    await tx
      .update(contentClaimCounterNotices)
      .set({ resolution: 'suit_filed', resolvedAt: now })
      .where(eq(contentClaimCounterNotices.id, notice.id));
    await appendEvent(tx, {
      claimId: claim.id,
      action: 'proof_of_suit_received',
      actorUserId: null,
      details: { counterNoticeId: notice.id, filedOn: input.filedOn },
    });
    if (notice.submittedByUserId) {
      await resolveStrike(tx, {
        claimId: claim.id,
        userId: notice.submittedByUserId,
        resolution: { status: 'confirmed', reason: 'suit_filed' },
        now,
      });
    }
    await settleClaim(tx, claim.id, now);
    const [after] = await tx
      .select({ state: contentClaims.state })
      .from(contentClaims)
      .where(eq(contentClaims.id, claim.id));
    return { replay: false, state: after?.state ?? locked.state, userId: notice.submittedByUserId };
  });

  if (!outcome.replay) {
    await tellOwner(claim.id, outcome.userId, `suit:${input.counterNoticeId}`, {
      type: 'contest_decided',
      outcome: 'upheld',
      factsSummary:
        'The person who made the claim told us they have filed a court action about this content. Under 17 U.S.C. § 512(g)(2)(C) the content stays removed until the court decides.',
    });
    if (outcome.userId) await applyRepeatInfringerPolicy(outcome.userId, now);
  }
  if (!claim) throw new NotFoundError('Content claim not found');
  return { reference: claim.reference, state: outcome.state };
}
