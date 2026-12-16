/**
 * Copyright notices with no person in the loop (17 U.S.C. § 512(c); the design is
 * docs/moderation/legal-flows-design.md §3).
 *
 *  - {@link validateIntake} checks a notice against § 512(c)(3)(A) (`dmca/validateNotice.ts`).
 *  - {@link rejectIncompleteNotice} closes an incomplete one and replies to the claimant
 *    with exactly the elements it lacks.
 *  - {@link autoActionCopyrightClaim} blocks a complete one at once, `received → actioned`,
 *    tells the owner with a statement of reasons and tells the claimant.
 *  - The directive acknowledgement handler finishes what a page needs: the application's
 *    answer names the author and the files the page showed, which are then blocked and told.
 *  - {@link processReceivedCopyrightClaims} is the sweep's net under all of it.
 */

import { and, eq, inArray, lte, sql } from '@oxy.so/db/drizzle';
import { DMCA_NOTICE_ELEMENTS, type DmcaNoticeElementCode } from '@oxy.so/contracts';
import { getDb, type Transaction } from '../../config/postgres';
import {
  applications,
  contentClaimCounterNotices,
  contentClaimTargets,
  contentClaims,
  files,
} from '../../db/schema';
import { logger } from '../../utils/logger';
import { assetService } from '../assetServiceSingleton';
import { findFilesByIds } from '../fileRepository';
import { missingElementLines, validateCopyrightNotice } from '../dmca/validateNotice';
import { recordStrike } from '../dmca/strikes.service';
import { registerDirectiveAckHandler } from '../legalModeration/directiveAcknowledgements';
import { queueModerationMail } from '../legalModeration/moderationMail.service';
import { createStatement } from '../legalModeration/statementOfReasons.service';
import { claimBlockStatement, claimPageStatement } from './claimStatements';
import {
  appendEvent,
  blockClaimTargetsAsSystem,
  blockHashes,
  ContentClaimStateConflictError,
  type IntakeNotice,
  lockClaim,
  ownersAreTold,
  transition,
} from './contentClaim.service';
import { counterNoticeUrl } from './contentClaim.mail';
import type { ResolvedContentUrl } from './contentClaimUrls';

/** Where a claimant resends a corrected notice. */
export const DMCA_FORM_URL = 'https://oxy.so/transparency/legal/';

/** Whether every file a notice names was already restored after an owner's counter-notice. */
async function allRestoredAfterCounterNotice(
  resolved: readonly (ResolvedContentUrl & { url: string })[],
): Promise<boolean> {
  const hashes = [
    ...new Set(resolved.flatMap((target) => (target.resolution === 'file' ? [target.sha256] : []))),
  ];
  // A notice that also names a page is not "the same files again".
  if (hashes.length === 0 || resolved.some((target) => target.resolution !== 'file')) return false;
  const restored = await getDb()
    .selectDistinct({ sha256: contentClaimTargets.sha256 })
    .from(contentClaimTargets)
    .innerJoin(
      contentClaimCounterNotices,
      eq(contentClaimCounterNotices.claimId, contentClaimTargets.claimId),
    )
    .where(
      and(
        inArray(contentClaimTargets.sha256, hashes),
        eq(contentClaimCounterNotices.resolution, 'reinstated'),
      ),
    );
  const got = new Set(restored.map((row) => row.sha256));
  return hashes.every((hash) => got.has(hash));
}

/** The § 512(c)(3)(A) elements a copyright notice lacks. */
export async function validateIntake(
  notice: IntakeNotice,
  resolved: readonly (ResolvedContentUrl & { url: string })[],
): Promise<DmcaNoticeElementCode[]> {
  return validateCopyrightNotice({
    signature: notice.signature,
    claimantName: notice.claimant.name,
    claimantEmail: notice.claimant.email,
    relationship: notice.claimant.relationship,
    description: notice.description,
    originalWorkUrl: notice.originalWorkUrl ?? null,
    goodFaith: notice.goodFaith,
    accurate: notice.accurate,
    authorizedUnderPerjury: notice.authorizedUnderPerjury,
    locatableUrls: resolved.filter((target) => target.resolution !== 'unresolved').length,
    allRestoredAfterCounterNotice: await allRestoredAfterCounterNotice(resolved),
  });
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * An incomplete notice: `received → rejected` in the intake's transaction, an audit event naming
 * what was missing, and the automatic reply to the claimant (to the address they gave, when it
 * is one) listing exactly those elements.
 */
export async function rejectIncompleteNotice(
  tx: Transaction,
  input: {
    claimId: string;
    reference: string;
    missing: readonly DmcaNoticeElementCode[];
    claimantEmail: string;
    now: Date;
  },
): Promise<void> {
  const claim = await lockClaim(tx, input.claimId);
  await transition(tx, claim, ['received'], 'rejected', 'rejected', input.now);
  await appendEvent(tx, {
    claimId: input.claimId,
    action: 'auto_rejected_incomplete',
    actorUserId: null,
    fromState: 'received',
    toState: 'rejected',
    details: { missing: [...input.missing], automated: true },
  });
  const to = input.claimantEmail.trim();
  if (!EMAIL.test(to)) return;
  await queueModerationMail(tx, {
    purpose: 'dmca_notice_incomplete',
    subject: `Your copyright notice ${input.reference} is incomplete`,
    paragraphs: [
      'Hi,',
      `We received your copyright notice (reference ${input.reference}). We could not act on it because it does not contain every element the law requires (17 U.S.C. § 512(c)(3)(A)). It is missing:`,
      missingElementLines(input.missing).join('\n'),
      `Nothing was removed. When you have the missing elements, send a new notice at ${DMCA_FORM_URL} — a complete notice is acted on immediately.`,
    ],
    subjectType: 'content_claim',
    subjectRefId: input.claimId,
    toAddress: to,
  });
}

/**
 * Act on a copyright claim that passed validation: block it, `received → actioned`. Idempotent
 * and safe to race: a claim that is no longer `received` is left as it is.
 */
export async function autoActionCopyrightClaim(
  claimId: string,
  options: { now?: Date } = {},
): Promise<boolean> {
  try {
    await blockClaimTargetsAsSystem(claimId, options.now);
    return true;
  } catch (error) {
    if (error instanceof ContentClaimStateConflictError) return false;
    throw error;
  }
}

/**
 * The sweep's net: claims `received` and automated that were not acted on (the process
 * died between the intake's commit and the block). Returns how many it acted on.
 */
export async function processReceivedCopyrightClaims(now: Date, limit = 25): Promise<number> {
  const stuck = await getDb()
    .select({ id: contentClaims.id })
    .from(contentClaims)
    .where(
      and(
        eq(contentClaims.state, 'received'),
        eq(contentClaims.automated, true),
        lte(contentClaims.createdAt, new Date(now.getTime() - 30_000)),
      ),
    )
    .limit(limit);
  let acted = 0;
  for (const claim of stuck) {
    try {
      if (await autoActionCopyrightClaim(claim.id, { now })) acted += 1;
    } catch (error) {
      logger.error(
        '[ContentClaims] Sweep could not act on a copyright claim',
        error instanceof Error ? error : new Error(String(error)),
        { claimId: claim.id },
      );
    }
  }
  return acted;
}

// ---------------------------------------------------------------------------
// What a page's directive learns from the application's answer
// ---------------------------------------------------------------------------

registerDirectiveAckHandler('content_claim', async (tx, acknowledged) => {
  const { directive, ack, afterCommit } = acknowledged;
  const claim = await lockClaim(tx, directive.sourceId);
  const now = new Date();
  const [target] = await tx
    .select()
    .from(contentClaimTargets)
    .where(
      and(
        eq(contentClaimTargets.claimId, claim.id),
        eq(contentClaimTargets.directiveId, directive.id),
      ),
    )
    .limit(1);
  if (!target) return;
  await appendEvent(tx, {
    claimId: claim.id,
    action: 'directive_acked',
    actorUserId: null,
    details: { targetId: target.id, outcome: ack.outcome },
  });
  if (directive.action !== 'restrict' || ack.outcome === 'not_found') return;

  // The files the page showed: their bytes are blocked too, so they cannot come back by upload.
  const fileIds = [...new Set(ack.files.map((file) => file.fileId))];
  const named = fileIds.length
    ? await tx
        .select({ id: files.id, sha256: files.sha256 })
        .from(files)
        .where(inArray(files.id, fileIds))
    : [];
  if (named.length > 0) {
    await tx
      .insert(contentClaimTargets)
      .values(
        named.map((file) => ({
          claimId: claim.id,
          source: 'service' as const,
          url: target.url,
          resolution: 'file' as const,
          fileId: file.id,
          sha256: file.sha256,
          blockedAt: now,
        })),
      )
      .onConflictDoNothing({
        target: [contentClaimTargets.claimId, contentClaimTargets.fileId],
        where: sql`${contentClaimTargets.fileId} is not null`,
      });
  }
  const blocked = await blockHashes(
    tx,
    claim.id,
    named.map((file) => file.sha256),
    now,
  );
  if (blocked.length > 0) {
    afterCommit.push(async () => {
      for (const file of await findFilesByIds(blocked.map((row) => row.id))) {
        await assetService.leaveServing(file);
      }
    });
  }

  const authorId = ack.author?.userId ?? null;
  if (!authorId) return;
  await tx
    .update(contentClaimTargets)
    .set({ authorUserId: authorId })
    .where(eq(contentClaimTargets.id, target.id));
  if (!ownersAreTold(claim)) return;

  const [app] = await tx
    .select({ name: applications.name })
    .from(applications)
    .where(eq(applications.id, directive.applicationId))
    .limit(1);
  const system = claim.automated;
  const created = await createStatement(
    claimPageStatement({
      claimId: claim.id,
      claimReference: claim.reference,
      claimKind: claim.kind,
      authorId,
      applicationName: app?.name ?? 'an Oxy application',
      entityType: directive.entityType,
      entityId: directive.entityId,
      fileIds: blocked.filter((row) => row.ownerUserId === authorId).map((row) => row.id),
      reviewedByStaff: !system,
    }),
    {
      sourceApplicationId: null,
      internal: true,
      counterNoticeUrl: counterNoticeUrl(claim.reference),
      contentApplicationId: directive.applicationId,
      now,
    },
    tx,
  );
  await tx.execute(
    sql`update moderation_directives set statement_id = ${created.id} where id = ${directive.id} and statement_id is null`,
  );
  // The files the author owns are covered by this statement; other owners of the same bytes get their own.
  for (const ownerId of new Set(
    blocked.map((row) => row.ownerUserId).filter((id): id is string => !!id && id !== authorId),
  )) {
    await createStatement(
      claimBlockStatement({
        claimId: claim.id,
        claimReference: claim.reference,
        claimKind: claim.kind,
        ownerId,
        files: blocked.filter((row) => row.ownerUserId === ownerId),
        reviewedByStaff: !system,
        now,
      }),
      {
        sourceApplicationId: null,
        internal: true,
        counterNoticeUrl: counterNoticeUrl(claim.reference),
        now,
      },
      tx,
    );
    if (system && claim.kind === 'copyright')
      await recordStrike(tx, { userId: ownerId, claimId: claim.id, now });
  }
  if (system && claim.kind === 'copyright') {
    await recordStrike(tx, { userId: authorId, claimId: claim.id, now });
  }
});

/** The names of the elements, for tests and the API's reply. */
export const DMCA_ELEMENT_CODES: readonly string[] = DMCA_NOTICE_ELEMENTS.map(
  (element) => element.code,
);
