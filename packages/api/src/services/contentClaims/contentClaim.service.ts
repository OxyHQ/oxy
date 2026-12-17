/**
 * Content claims (ADR 0043 D10): the intake, the staff review, and the
 * takedown it decides.
 *
 * ## The intake
 *
 * {@link submitContentClaim} stores a claim as `received`: the claimant's
 * identity and statement SEALED (`content_claim_claimants`), each URL as a
 * target resolved to the Oxy file it names when it names one
 * (`contentClaimUrls.ts`), the first audit event, and the claimant's
 * confirmation email in the outbox — one transaction, so a claim never exists
 * without its record and its email, and an email is never sent for a claim
 * that rolled back.
 *
 * ## The review
 *
 * Every transition is ONE conditional write on the state it leaves, under a
 * row lock on the claim, so two reviewers acting at once cannot both succeed
 * (409 `CONTENT_CLAIM_STATE_CONFLICT`, naming the state it is in now). Each
 * appends its audit event and queues its emails in the same transaction.
 *
 * ## The takedown
 *
 * {@link blockClaimTargets} acts on BYTES: for each chosen target's SHA-256 it
 * puts the hash on `blocked_content_hashes` and moves EVERY live row holding
 * it — any owner's, `active` or `trash` — to `blocked`, under the content-hash
 * locks every insert of those bytes takes (so an upload racing the block is
 * either blocked with the rest or refused). `file.blocked` is queued for the
 * owning application and every referencing one (D9), and an email for each
 * owning account. After commit each row leaves serving: off `public/`, the
 * CDN invalidated (`assetService.leaveServing`, the stage-2 machinery).
 *
 * {@link reinstateClaim} undoes this claim's blocks: its blocklist rows go,
 * and every row whose bytes no OTHER claim still blocks returns to `active`
 * (or to `trash`, when `trashed_at` says it was there), is served again
 * (`enterServing`), and `file.unblocked` is queued.
 */

import crypto from 'node:crypto';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from '@oxy.so/db/drizzle';
import {
  CLOSED_CONTENT_CLAIM_STATES,
  CONTENT_CLAIM_ERROR_CODES,
  COUNTER_NOTICE_STATEMENT_VERSION,
  type ContentClaimCounterNotice,
  type ContentClaimCounterNoticeResponse,
  type ContentClaimCounterNoticeView,
  type ContentClaimDetailView,
  type ContentClaimEventAction,
  type ContentClaimEventView,
  type ClaimantRelationship,
  type ContentClaimKind,
  type DmcaNoticeElementCode,
  type ContentClaimListResponse,
  type ContentClaimState,
  type ContentClaimSubmission,
  type ContentClaimSummaryView,
  type ContentClaimTargetView,
  ERASURE_REQUEST_DEADLINE_DAYS,
  isErasureRequest,
  OPEN_CONTENT_CLAIM_STATES,
  type ContentReferral,
  type ContentReferralReason,
} from '@oxy.so/contracts';
import { isUniqueViolation, qualified, uuidv7 } from '@oxy.so/db';
import { getDb, type Transaction } from '../../config/postgres';
import {
  blockedContentHashes,
  CONTENT_CLAIMANT_RETENTION_SECONDS,
  contentClaimClaimants,
  contentClaimCounterNotices,
  contentClaimEvents,
  contentClaimNotifications,
  contentClaimSuitNotices,
  contentClaimTargets,
  contentClaims,
  type ContentClaimNotificationKind,
  type ContentClaimRow,
  files,
} from '../../db/schema';
import { ApiError, BadRequestError, NotFoundError } from '../../utils/error';
import { logger } from '../../utils/logger';
import { openSecret, sealSecret } from '../../utils/secretBox';
import { assetService } from '../assetServiceSingleton';
import { CONTENT_HASH_LOCK_NAMESPACE } from '../contentHashLock';
import { recordFileEvents } from '../fileEvents.service';
import { findFilesByIds } from '../fileRepository';
import { counterNoticeUrl } from './contentClaim.mail';
import { issueDirective } from '../legalModeration/moderationDirectives.service';
import { createStatement } from '../legalModeration/statementOfReasons.service';
import { contestStrike, recordStrike } from '../dmca/strikes.service';
import { openJuryCase } from '../legalModeration/juryCases.service';
import { statutoryDates, tellOwner } from './counterNoticeClock';
import { claimBlockStatement } from './claimStatements';
import { stillBlocked } from './contentBlocklist';
import { resolveContentUrl } from './contentClaimUrls';
import {
  autoActionCopyrightClaim,
  rejectIncompleteNotice,
  validateIntake,
} from './copyrightAutomation';

const DAY_MS = 24 * 60 * 60 * 1000;
const REFERENCE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const REFERENCE_ATTEMPTS = 5;
/** Staff text (a reason, a counter-notice summary, a note): bounded, never blank. */
export const CONTENT_CLAIM_NOTE_MAX_LENGTH = 5000;

/** The claim moved on (or was never in) the state an action needs. */
export class ContentClaimStateConflictError extends ApiError {
  constructor(state: ContentClaimState, action: string) {
    super(
      409,
      `This claim is ${state.replace('_', ' ')}; it cannot be ${action} now.`,
      'CONTENT_CLAIM_STATE_CONFLICT',
      { state },
    );
    this.name = 'ContentClaimStateConflictError';
  }
}

/**
 * A claim the system handles (an automated copyright notice) is not for staff to review, act on
 * or answer: nobody at Oxy reviews it (docs/moderation/legal-flows-design.md).
 */
export class ContentClaimAutomatedError extends ApiError {
  constructor() {
    super(
      409,
      'This claim is handled automatically; nobody at Oxy reviews or decides it.',
      'CONTENT_CLAIM_AUTOMATED',
    );
    this.name = 'ContentClaimAutomatedError';
  }
}

function refuseAutomated(claim: Pick<ContentClaimRow, 'automated'>): void {
  if (claim.automated) throw new ContentClaimAutomatedError();
}

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

/** `OXY-XXXX-XXXX`, Crockford base32 (40 random bits). */
export function newClaimReference(): string {
  const bytes = crypto.randomBytes(8);
  const chars = [...bytes].map((byte) => REFERENCE_ALPHABET[byte % 32]).join('');
  return `OXY-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

type ClaimantField =
  'name' | 'email' | 'organization' | 'signature' | 'description' | 'originalWorkUrl';

export function claimantContext(claimId: string, field: ClaimantField): string {
  return `content-claim|${claimId}|${field}`;
}

export function sealClaimant(claimId: string, field: ClaimantField, value: string): string {
  return sealSecret(value, claimantContext(claimId, field));
}

export function openClaimant(claimId: string, field: ClaimantField, sealed: string): string {
  return openSecret(sealed, claimantContext(claimId, field));
}

export const CLOSED_STATES: readonly ContentClaimState[] = CLOSED_CONTENT_CLAIM_STATES;
const OPEN_STATES: readonly ContentClaimState[] = OPEN_CONTENT_CLAIM_STATES;

function isClosedState(state: ContentClaimState): boolean {
  return CLOSED_STATES.includes(state);
}

/**
 * A claimant row past its `expires_at` is erased whether or not the expiry
 * sweep has deleted it yet (`db/expiry.ts`): every read says so itself.
 */
export function claimantNotExpired() {
  return or(
    isNull(contentClaimClaimants.expiresAt),
    sql`${contentClaimClaimants.expiresAt} > now()`,
  );
}

function cleanNote(note: string | undefined | null, required: boolean): string | null {
  const value = note?.trim() ?? '';
  if (!value) {
    if (required) throw new BadRequestError('A note is required for this action');
    return null;
  }
  if (value.length > CONTENT_CLAIM_NOTE_MAX_LENGTH) {
    throw new BadRequestError(`Keep the note to ${CONTENT_CLAIM_NOTE_MAX_LENGTH} characters`);
  }
  return value;
}

/** Take the content-hash lock of each hash, in ONE order, inside `tx`. */
export async function lockContentHashes(
  tx: Transaction,
  sha256s: readonly string[],
): Promise<void> {
  for (const sha256 of [...new Set(sha256s)].sort()) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${CONTENT_HASH_LOCK_NAMESPACE + sha256}, 0))`,
    );
  }
}

export async function appendEvent(
  tx: Transaction,
  event: {
    claimId: string;
    action: ContentClaimEventAction;
    actorUserId: string | null;
    fromState?: ContentClaimState | null;
    toState?: ContentClaimState | null;
    note?: string | null;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  await tx.insert(contentClaimEvents).values({
    claimId: event.claimId,
    action: event.action,
    actorUserId: event.actorUserId,
    fromState: event.fromState ?? null,
    toState: event.toState ?? null,
    note: event.note ?? null,
    details: event.details ?? {},
  });
}

export async function queueNotifications(
  tx: Transaction,
  claimId: string,
  kind: ContentClaimNotificationKind,
  recipients: { claimant?: boolean; accountIds?: readonly string[] },
): Promise<number> {
  const values: (typeof contentClaimNotifications.$inferInsert)[] = [];
  if (recipients.claimant) values.push({ claimId, kind, recipient: 'claimant' });
  for (const accountId of new Set(recipients.accountIds ?? [])) {
    values.push({ claimId, kind, recipient: 'account', recipientUserId: accountId });
  }
  if (values.length > 0) await tx.insert(contentClaimNotifications).values(values);
  return values.length;
}

/**
 * Whether a claim has a claimant to write to. A referral (ADR 0043 D14) has
 * none: the service that referred it is not a person, and is told nothing.
 */
export function hasClaimant(claim: Pick<ContentClaimRow, 'referralReason'>): boolean {
  return claim.referralReason === null;
}

/**
 * Whether the owners of a claim's blocked files are sent its emails and may
 * answer it with a counter-notice. Not for `child_safety`: the email invites
 * a dispute and names the reference a counter-notice quotes, and neither
 * belongs with material that may exploit a minor. Staff can still record a
 * dispute and reinstate.
 */
export function ownersAreTold(claim: Pick<ContentClaimRow, 'referralReason'>): boolean {
  return claim.referralReason !== 'child_safety';
}

/** Lock the claim row; 404 when there is none. */
export async function lockClaim(tx: Transaction, claimId: string): Promise<ContentClaimRow> {
  const [row] = await tx
    .select()
    .from(contentClaims)
    .where(eq(contentClaims.id, claimId))
    .for('update');
  if (!row) throw new NotFoundError('Content claim not found');
  return row;
}

/**
 * Move a LOCKED claim from one of `from` to `to`; 409 otherwise. Closing it
 * stamps `closed_at` and starts the claimant statement's retention clock.
 */
export async function transition(
  tx: Transaction,
  claim: ContentClaimRow,
  from: readonly ContentClaimState[],
  to: ContentClaimState,
  action: string,
  now: Date,
): Promise<void> {
  if (!from.includes(claim.state)) throw new ContentClaimStateConflictError(claim.state, action);
  const closing = isClosedState(to);
  const updated = await tx
    .update(contentClaims)
    .set({ state: to, ...(closing ? { closedAt: now } : {}) })
    .where(and(eq(contentClaims.id, claim.id), inArray(contentClaims.state, [...from])))
    .returning({ id: contentClaims.id });
  if (updated.length !== 1) throw new ContentClaimStateConflictError(claim.state, action);
  if (closing) {
    // The claimant's statement and every owner's counter-notice go on one clock.
    const expiresAt = new Date(now.getTime() + CONTENT_CLAIMANT_RETENTION_SECONDS * 1000);
    await tx
      .update(contentClaimClaimants)
      .set({ expiresAt })
      .where(eq(contentClaimClaimants.claimId, claim.id));
    await tx
      .update(contentClaimCounterNotices)
      .set({ expiresAt })
      .where(eq(contentClaimCounterNotices.claimId, claim.id));
    await tx
      .update(contentClaimSuitNotices)
      .set({ expiresAt })
      .where(eq(contentClaimSuitNotices.claimId, claim.id));
  }
}

// ---------------------------------------------------------------------------
// The intake
// ---------------------------------------------------------------------------

export interface SubmitContentClaimOptions {
  /** The signed-in account that submitted it, when there is one. */
  submittedByUserId: string | null;
  /** The hosts the Oxy API answers on (the request's own, and the canonical). */
  apiHosts: readonly string[];
  /** The CDN host; defaults to `ASSET_CDN_URL`'s. */
  cdnHost?: string | null;
  now?: Date;
}

/** What a claim's intake works from: a strict submission, or a copyright notice that may lack elements. */
export interface IntakeNotice {
  kind: ContentClaimKind;
  contentUrls: readonly string[];
  description: string;
  originalWorkUrl?: string | null;
  claimant: {
    name: string;
    email: string;
    organization?: string | null;
    relationship: ClaimantRelationship;
  };
  goodFaith: boolean;
  accurate: boolean;
  authorizedUnderPerjury: boolean;
  signature: string;
}

function noticeOf(input: ContentClaimSubmission): IntakeNotice {
  return {
    kind: input.kind,
    contentUrls: input.contentUrls,
    description: input.description,
    originalWorkUrl: input.originalWorkUrl ?? null,
    claimant: {
      name: input.claimant.name,
      email: input.claimant.email,
      organization: input.claimant.organization ?? null,
      relationship: input.claimant.relationship,
    },
    goodFaith: input.statements.goodFaith,
    accurate: input.statements.accurate,
    authorizedUnderPerjury: input.statements.authorizedUnderPerjury === true,
    signature: input.signature,
  };
}

/** What intake did with a claim. */
export interface IntakeResult {
  id: string;
  reference: string;
  /** The § 512(c)(3) elements a copyright notice lacked; empty for a complete one and for every other kind. */
  missing: DmcaNoticeElementCode[];
}

/**
 * Store a claim, its targets, its first event and its confirmation email — and, for a
 * COPYRIGHT notice, check it against § 512(c)(3) at once: an incomplete one is closed
 * with a reply listing what it lacks; a complete one is acted on by
 * {@link autoActionCopyrightClaim} with no person in the loop.
 */
export async function intakeClaim(
  notice: IntakeNotice,
  options: SubmitContentClaimOptions,
): Promise<IntakeResult> {
  const now = options.now ?? new Date();
  const urls = [...new Set(notice.contentUrls)];
  const resolved = await Promise.all(
    urls.map(async (url) => ({
      url,
      ...(await resolveContentUrl(url, { apiHosts: options.apiHosts, cdnHost: options.cdnHost })),
    })),
  );
  const erasure = isErasureRequest(notice.kind, notice.claimant.relationship);
  const copyright = notice.kind === 'copyright';
  const missing = copyright ? await validateIntake(notice, resolved) : [];

  for (let attempt = 1; ; attempt += 1) {
    const id = uuidv7();
    const reference = newClaimReference();
    try {
      await getDb().transaction(async (tx) => {
        await tx.insert(contentClaims).values({
          id,
          reference,
          kind: notice.kind,
          relationship: notice.claimant.relationship,
          automated: copyright,
          submittedByUserId: options.submittedByUserId,
          deadlineAt: erasure
            ? new Date(now.getTime() + ERASURE_REQUEST_DEADLINE_DAYS * DAY_MS)
            : null,
          createdAt: now,
          updatedAt: now,
        });
        await tx.insert(contentClaimClaimants).values({
          claimId: id,
          nameCiphertext: sealClaimant(id, 'name', notice.claimant.name),
          emailCiphertext: sealClaimant(id, 'email', notice.claimant.email),
          organizationCiphertext: notice.claimant.organization
            ? sealClaimant(id, 'organization', notice.claimant.organization)
            : null,
          signatureCiphertext: sealClaimant(id, 'signature', notice.signature),
          descriptionCiphertext: sealClaimant(id, 'description', notice.description),
          originalWorkUrlCiphertext: notice.originalWorkUrl
            ? sealClaimant(id, 'originalWorkUrl', notice.originalWorkUrl)
            : null,
        });
        const seenFiles = new Set<string>();
        const targets = resolved.filter((target) => {
          if (target.resolution !== 'file') return true;
          if (seenFiles.has(target.fileId)) return false;
          seenFiles.add(target.fileId);
          return true;
        });
        if (targets.length > 0) {
          await tx.insert(contentClaimTargets).values(
            targets.map((target) => ({
              claimId: id,
              source: 'claimant' as const,
              url: target.url,
              resolution: target.resolution,
              fileId: target.resolution === 'file' ? target.fileId : null,
              sha256: target.resolution === 'file' ? target.sha256 : null,
              applicationId: target.resolution === 'app_resource' ? target.applicationId : null,
              entityType: target.resolution === 'app_resource' ? target.entityType : null,
              entityId: target.resolution === 'app_resource' ? target.entityId : null,
            })),
          );
        }
        await appendEvent(tx, {
          claimId: id,
          action: 'submitted',
          actorUserId: options.submittedByUserId,
          toState: 'received',
          details: {
            targets: targets.length,
            resolved: targets.filter((target) => target.resolution !== 'unresolved').length,
            erasureRequest: erasure,
            ...(copyright
              ? {
                  statements: {
                    goodFaith: notice.goodFaith,
                    accurate: notice.accurate,
                    authorizedUnderPerjury: notice.authorizedUnderPerjury,
                  },
                }
              : {}),
          },
        });
        if (missing.length > 0) {
          await rejectIncompleteNotice(tx, {
            claimId: id,
            reference,
            missing,
            claimantEmail: notice.claimant.email,
            now,
          });
        } else {
          await queueNotifications(tx, id, 'claim_received', { claimant: true });
        }
      });
      logger.info('[ContentClaims] Claim received', {
        claimId: id,
        kind: notice.kind,
        targets: resolved.length,
        ...(missing.length > 0 ? { incomplete: missing.length } : {}),
      });
      if (copyright && missing.length === 0) {
        try {
          await autoActionCopyrightClaim(id, { now });
        } catch (error) {
          // The claim is stored and `received`: the sweep acts on it at its next tick.
          logger.error(
            '[ContentClaims] Automatic takedown failed; the sweep retries it',
            error instanceof Error ? error : new Error(String(error)),
            { claimId: id },
          );
        }
      }
      return { id, reference, missing };
    } catch (error) {
      if (
        attempt < REFERENCE_ATTEMPTS &&
        isUniqueViolation(error, 'content_claims_reference_key')
      ) {
        continue;
      }
      throw error;
    }
  }
}

/** Store a claim, its targets, its first event and its confirmation email. */
export async function submitContentClaim(
  input: ContentClaimSubmission,
  options: SubmitContentClaimOptions,
): Promise<{ id: string; reference: string }> {
  const { id, reference } = await intakeClaim(noticeOf(input), options);
  return { id, reference };
}

// ---------------------------------------------------------------------------
// A service's referral (ADR 0043 D14)
// ---------------------------------------------------------------------------

export interface SubmitContentReferralOptions {
  /** The Oxy application referring the content: the verified workload's, never a body field. */
  applicationId: string;
  now?: Date;
}

/** What makes two referrals the same one: who, why and exactly which targets. */
function referralKeyOf(
  applicationId: string,
  reason: ContentReferralReason,
  fileIds: readonly string[],
  pageUrls: readonly string[],
): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([applicationId, reason, [...fileIds].sort(), [...pageUrls].sort()]))
    .digest('hex');
}

/**
 * An Oxy service refers content it hosts to the claim review: a claim with a
 * reason and no claimant, its targets, its first event and the email that
 * tells the staff.
 *
 * Every file must exist (a referral naming a file Oxy does not hold is a
 * mistake the service should hear about, `400`). The same referral again
 * answers with the open claim it already has: the unique index on
 * `referral_key` among open claims decides, not a read before the write.
 */
export async function submitContentReferral(
  input: ContentReferral,
  options: SubmitContentReferralOptions,
): Promise<{ id: string; reference: string }> {
  const now = options.now ?? new Date();
  const fileIds = [...new Set(input.fileIds)];
  const pageUrls = [...new Set(input.pageUrls)];
  const referralKey = referralKeyOf(options.applicationId, input.reason, fileIds, pageUrls);

  const named =
    fileIds.length === 0
      ? []
      : await getDb()
          .select({ id: files.id, sha256: files.sha256 })
          .from(files)
          .where(inArray(files.id, fileIds));
  if (named.length !== fileIds.length) {
    const found = new Set(named.map((file) => file.id));
    throw new ApiError(
      400,
      'A referral names files Oxy does not hold',
      'CONTENT_REFERRAL_UNKNOWN_FILES',
      { fileIds: fileIds.filter((id) => !found.has(id)) },
    );
  }

  const existing = async () => {
    const [open] = await getDb()
      .select({ id: contentClaims.id, reference: contentClaims.reference })
      .from(contentClaims)
      .where(
        and(
          eq(contentClaims.referralKey, referralKey),
          inArray(contentClaims.state, [...OPEN_STATES]),
        ),
      )
      .limit(1);
    return open;
  };

  for (let attempt = 1; ; attempt += 1) {
    const id = uuidv7();
    const reference = newClaimReference();
    try {
      await getDb().transaction(async (tx) => {
        await tx.insert(contentClaims).values({
          id,
          reference,
          kind: 'illegal_content',
          relationship: null,
          referralReason: input.reason,
          referredByApplicationId: options.applicationId,
          referralKey,
          createdAt: now,
          updatedAt: now,
        });
        await tx.insert(contentClaimTargets).values([
          ...named.map((file) => ({
            claimId: id,
            source: 'service' as const,
            url: null,
            resolution: 'file' as const,
            fileId: file.id,
            sha256: file.sha256,
          })),
          ...pageUrls.map((url) => ({
            claimId: id,
            source: 'service' as const,
            url,
            resolution: 'unresolved' as const,
            fileId: null,
            sha256: null,
          })),
        ]);
        await appendEvent(tx, {
          claimId: id,
          action: 'referred',
          actorUserId: null,
          toState: 'received',
          details: {
            reason: input.reason,
            applicationId: options.applicationId,
            files: named.length,
            pages: pageUrls.length,
          },
        });
        await tx
          .insert(contentClaimNotifications)
          .values({ claimId: id, kind: 'referral_staff', recipient: 'staff' });
      });
      logger.info('[ContentClaims] Referral received', {
        claimId: id,
        reason: input.reason,
        applicationId: options.applicationId,
        files: named.length,
        pages: pageUrls.length,
      });
      return { id, reference };
    } catch (error) {
      if (isUniqueViolation(error, 'content_claims_open_referral_key')) {
        const open = await existing();
        if (open) return open;
        // It closed between the refusal and the read: this referral is new again.
        if (attempt < REFERENCE_ATTEMPTS) continue;
      }
      if (
        attempt < REFERENCE_ATTEMPTS &&
        isUniqueViolation(error, 'content_claims_reference_key')
      ) {
        continue;
      }
      throw error;
    }
  }
}

// ---------------------------------------------------------------------------
// The queue and the detail
// ---------------------------------------------------------------------------

export type ContentClaimDeadlineFilter = 'overdue' | 'due_soon' | 'any';

export interface ListContentClaimsOptions {
  states?: readonly ContentClaimState[];
  kinds?: readonly ContentClaimKind[];
  /** Only referrals for one of these reasons. */
  referralReasons?: readonly ContentReferralReason[];
  /** Only claims with a statutory deadline: past it, within 7 days of it, or any. */
  deadline?: ContentClaimDeadlineFilter;
  limit: number;
  cursor?: string;
  now?: Date;
}

/** Days before an erasure deadline the queue calls it "due soon". */
export const CONTENT_CLAIM_DUE_SOON_DAYS = 7;

interface QueueCursor {
  /** Sort key: the deadline (deadline sort) or the received time, as ms. */
  t: number;
  id: string;
}

function encodeCursor(cursor: QueueCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(raw: string): QueueCursor {
  try {
    const value = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as Partial<QueueCursor>;
    if (typeof value.t === 'number' && typeof value.id === 'string')
      return { t: value.t, id: value.id };
  } catch {
    // fall through
  }
  throw new BadRequestError('Invalid cursor');
}

// `qualified`: a bare column in a correlated subquery resolves against the
// subquery's own table (`schema/CONVENTIONS.md`, "the second guise").
const targetCount = sql<number>`(select count(*)::int from content_claim_targets ct where ct.claim_id = ${qualified(contentClaims.id)})`;
const blockedTargetCount = sql<number>`(select count(*)::int from content_claim_targets ct where ct.claim_id = ${qualified(contentClaims.id)} and ct.blocked_at is not null and ct.unblocked_at is null)`;

function summaryOf(
  row: ContentClaimRow & { targetCount: number; blockedTargetCount: number },
): ContentClaimSummaryView {
  return {
    id: row.id,
    reference: row.reference,
    kind: row.kind,
    relationship: row.relationship,
    referral: row.referralReason
      ? { reason: row.referralReason, applicationId: row.referredByApplicationId }
      : null,
    state: row.state,
    deadlineAt: row.deadlineAt?.toISOString() ?? null,
    targetCount: row.targetCount,
    blockedTargetCount: row.blockedTargetCount,
    receivedAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
  };
}

/**
 * One page of the queue. Newest first; with a `deadline` filter, the claims
 * that have one (erasure requests), soonest due first, open ones only.
 */
export async function listContentClaims(
  options: ListContentClaimsOptions,
): Promise<ContentClaimListResponse> {
  const now = options.now ?? new Date();
  const byDeadline = options.deadline !== undefined;
  const cursor = options.cursor ? decodeCursor(options.cursor) : undefined;
  const filters = [
    options.states?.length ? inArray(contentClaims.state, [...options.states]) : undefined,
    options.kinds?.length ? inArray(contentClaims.kind, [...options.kinds]) : undefined,
    options.referralReasons?.length
      ? inArray(contentClaims.referralReason, [...options.referralReasons])
      : undefined,
  ];
  if (byDeadline) {
    filters.push(
      isNotNull(contentClaims.deadlineAt),
      inArray(contentClaims.state, [...OPEN_STATES]),
    );
    if (options.deadline === 'overdue') filters.push(lt(contentClaims.deadlineAt, now));
    if (options.deadline === 'due_soon') {
      filters.push(
        lte(
          contentClaims.deadlineAt,
          new Date(now.getTime() + CONTENT_CLAIM_DUE_SOON_DAYS * DAY_MS),
        ),
      );
    }
  }
  if (cursor) {
    const at = new Date(cursor.t);
    filters.push(
      byDeadline
        ? or(
            sql`${contentClaims.deadlineAt} > ${at}`,
            and(eq(contentClaims.deadlineAt, at), sql`${contentClaims.id} > ${cursor.id}`),
          )
        : or(
            lt(contentClaims.createdAt, at),
            and(eq(contentClaims.createdAt, at), lt(contentClaims.id, cursor.id)),
          ),
    );
  }

  const rows = await getDb()
    .select({
      claim: contentClaims,
      targetCount,
      blockedTargetCount,
    })
    .from(contentClaims)
    .where(and(...filters))
    .orderBy(
      ...(byDeadline
        ? [asc(contentClaims.deadlineAt), asc(contentClaims.id)]
        : [desc(contentClaims.createdAt), desc(contentClaims.id)]),
    )
    .limit(options.limit + 1);

  const page = rows.slice(0, options.limit);
  const last = page.at(-1);
  return {
    claims: page.map((row) =>
      summaryOf({
        ...row.claim,
        targetCount: row.targetCount,
        blockedTargetCount: row.blockedTargetCount,
      }),
    ),
    nextCursor:
      rows.length > options.limit && last
        ? encodeCursor({
            t: (byDeadline
              ? (last.claim.deadlineAt ?? last.claim.createdAt)
              : last.claim.createdAt
            ).getTime(),
            id: last.claim.id,
          })
        : null,
  };
}

function ownerKindOf(row: { ownerUserId: string | null; ownerApplicationId: string | null }) {
  if (row.ownerUserId) return 'account' as const;
  if (row.ownerApplicationId) return 'application' as const;
  return 'platform' as const;
}

/** A claim in full, the claimant's statement opened. */
export async function getContentClaim(claimId: string): Promise<ContentClaimDetailView> {
  const db = getDb();
  const [row] = await db
    .select({ claim: contentClaims, targetCount, blockedTargetCount })
    .from(contentClaims)
    .where(eq(contentClaims.id, claimId))
    .limit(1);
  if (!row) throw new NotFoundError('Content claim not found');
  const claim = row.claim;

  const [claimantRow] = await db
    .select()
    .from(contentClaimClaimants)
    .where(and(eq(contentClaimClaimants.claimId, claimId), claimantNotExpired()))
    .limit(1);

  const targetRows = await db
    .select({
      target: contentClaimTargets,
      file: {
        id: files.id,
        status: files.status,
        visibility: files.visibility,
        mime: files.mime,
        size: files.size,
        ownerUserId: files.ownerUserId,
        ownerApplicationId: files.ownerApplicationId,
      },
    })
    .from(contentClaimTargets)
    .leftJoin(files, eq(files.id, contentClaimTargets.fileId))
    .where(eq(contentClaimTargets.claimId, claimId))
    .orderBy(asc(contentClaimTargets.createdAt), asc(contentClaimTargets.id));

  const eventRows = await db
    .select()
    .from(contentClaimEvents)
    .where(eq(contentClaimEvents.claimId, claimId))
    .orderBy(asc(contentClaimEvents.createdAt), asc(contentClaimEvents.id));

  const targets: ContentClaimTargetView[] = targetRows.map(({ target, file }) => ({
    id: target.id,
    source: target.source,
    url: target.url,
    resolution: target.resolution,
    fileId: target.fileId,
    sha256: target.sha256,
    file: file
      ? {
          id: file.id,
          status: file.status,
          visibility: file.visibility,
          mime: file.mime,
          size: file.size,
          ownerKind: ownerKindOf(file),
          ownerUserId: file.ownerUserId,
          ownerApplicationId: file.ownerApplicationId,
        }
      : null,
    blockedAt: target.blockedAt?.toISOString() ?? null,
    unblockedAt: target.unblockedAt?.toISOString() ?? null,
    createdAt: target.createdAt.toISOString(),
  }));

  const counterNotices = await listCounterNoticeViews(claimId);

  const events: ContentClaimEventView[] = eventRows.map((event) => ({
    id: event.id,
    action: event.action,
    actorUserId: event.actorUserId,
    fromState: event.fromState,
    toState: event.toState,
    note: event.note,
    details: event.details,
    createdAt: event.createdAt.toISOString(),
  }));

  return {
    ...summaryOf({
      ...claim,
      targetCount: row.targetCount,
      blockedTargetCount: row.blockedTargetCount,
    }),
    submittedByUserId: claim.submittedByUserId,
    claimant: claimantRow
      ? {
          name: openClaimant(claimId, 'name', claimantRow.nameCiphertext),
          email: openClaimant(claimId, 'email', claimantRow.emailCiphertext),
          organization: claimantRow.organizationCiphertext
            ? openClaimant(claimId, 'organization', claimantRow.organizationCiphertext)
            : null,
          signature: openClaimant(claimId, 'signature', claimantRow.signatureCiphertext),
          description: openClaimant(claimId, 'description', claimantRow.descriptionCiphertext),
          originalWorkUrl: claimantRow.originalWorkUrlCiphertext
            ? openClaimant(claimId, 'originalWorkUrl', claimantRow.originalWorkUrlCiphertext)
            : null,
        }
      : null,
    claimantExpiresAt: claimantRow?.expiresAt?.toISOString() ?? null,
    targets,
    events,
    counterNotices,
  };
}

/** One target of one claim, with its file id: the preview's authorization. */
export async function findClaimTarget(
  claimId: string,
  targetId: string,
): Promise<{ id: string; fileId: string | null } | null> {
  const [row] = await getDb()
    .select({ id: contentClaimTargets.id, fileId: contentClaimTargets.fileId })
    .from(contentClaimTargets)
    .where(and(eq(contentClaimTargets.id, targetId), eq(contentClaimTargets.claimId, claimId)))
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------
// The review
// ---------------------------------------------------------------------------

export interface StaffAction {
  actorUserId: string;
  now?: Date;
}

/** `received → reviewing`. */
export async function startContentClaimReview(claimId: string, action: StaffAction): Promise<void> {
  const now = action.now ?? new Date();
  await getDb().transaction(async (tx) => {
    const claim = await lockClaim(tx, claimId);
    refuseAutomated(claim);
    await transition(tx, claim, ['received'], 'reviewing', 'reviewed', now);
    await appendEvent(tx, {
      claimId,
      action: 'review_started',
      actorUserId: action.actorUserId,
      fromState: claim.state,
      toState: 'reviewing',
    });
  });
}

/**
 * Staff attach files by id — what an unresolved page URL shows, or anything
 * else the claim covers. Each becomes a `staff` target (once per file per
 * claim). Allowed while the claim can still lead to a block.
 */
export async function attachClaimTargets(
  claimId: string,
  action: StaffAction & { fileIds: readonly string[]; url?: string | null },
): Promise<{ attached: string[]; alreadyAttached: string[] }> {
  const fileIds = [...new Set(action.fileIds)];
  if (fileIds.length === 0) throw new BadRequestError('Name at least one file id');
  return getDb().transaction(async (tx) => {
    const claim = await lockClaim(tx, claimId);
    if (!['received', 'reviewing', 'actioned'].includes(claim.state)) {
      throw new ContentClaimStateConflictError(claim.state, 'given more files');
    }
    const found = await tx
      .select({ id: files.id, sha256: files.sha256 })
      .from(files)
      .where(inArray(files.id, fileIds));
    const missing = fileIds.filter((id) => !found.some((row) => row.id === id));
    if (missing.length > 0) {
      throw new ApiError(404, 'No file has this id', 'FILE_NOT_FOUND', { fileIds: missing });
    }
    const inserted = await tx
      .insert(contentClaimTargets)
      .values(
        found.map((row) => ({
          claimId,
          source: 'staff' as const,
          url: action.url ?? null,
          resolution: 'file' as const,
          fileId: row.id,
          sha256: row.sha256,
        })),
      )
      .onConflictDoNothing({
        target: [contentClaimTargets.claimId, contentClaimTargets.fileId],
        where: sql`${contentClaimTargets.fileId} is not null`,
      })
      .returning({ fileId: contentClaimTargets.fileId });
    const attached = inserted.map((row) => row.fileId).filter((id): id is string => id !== null);
    await appendEvent(tx, {
      claimId,
      action: 'targets_attached',
      actorUserId: action.actorUserId,
      details: { fileIds: attached, ...(action.url ? { url: action.url } : {}) },
    });
    return { attached, alreadyAttached: fileIds.filter((id) => !attached.includes(id)) };
  });
}

/** What a block did. */
export interface BlockResult {
  targetsBlocked: number;
  hashesBlocked: number;
  filesBlocked: number;
  ownersNotified: number;
}

/**
 * Put `hashes` on the blocklist for `claimId` and move EVERY live row holding them to
 * `blocked`, under the content-hash locks every insert of those bytes takes; queue
 * `file.blocked` for each. Returns the rows it blocked.
 */
export async function blockHashes(
  tx: Transaction,
  claimId: string,
  hashes: readonly string[],
  now: Date,
): Promise<{ id: string; ownerUserId: string | null; originalName: string | null }[]> {
  const sorted = [...new Set(hashes)].sort();
  if (sorted.length === 0) return [];
  await lockContentHashes(tx, sorted);
  await tx
    .insert(blockedContentHashes)
    .values(sorted.map((sha256) => ({ sha256, claimId })))
    .onConflictDoNothing();
  const blocked = await tx
    .update(files)
    .set({ status: 'blocked' })
    .where(and(inArray(files.sha256, sorted), inArray(files.status, ['active', 'trash'])))
    .returning({ id: files.id, ownerUserId: files.ownerUserId, originalName: files.originalName });
  await recordFileEvents(
    tx,
    'file.blocked',
    blocked.map((row) => row.id),
    { occurredAt: now },
  );
  return blocked;
}

interface BlockCoreOptions {
  /** The system acts: a copyright notice that passed validation, no reviewer. */
  system: boolean;
  actorUserId: string | null;
  targetIds?: readonly string[];
  note?: string | null;
  now: Date;
}

/**
 * Block targets: all the claim's unblocked file targets (or the ones named), and — for the
 * system — a `restrict` directive for every page target. Staff: `reviewing → actioned` the
 * first time, and further blocks while `actioned`. System: `received → actioned`.
 */
async function blockClaimTargetsCore(
  claimId: string,
  options: BlockCoreOptions,
): Promise<BlockResult> {
  const { now, system } = options;
  const note = cleanNote(options.note, false);
  const outcome = await getDb().transaction(async (tx) => {
    const claim = await lockClaim(tx, claimId);
    if (!system) refuseAutomated(claim);
    const entry: ContentClaimState = system ? 'received' : 'reviewing';
    if (claim.state !== entry && claim.state !== 'actioned') {
      throw new ContentClaimStateConflictError(claim.state, 'acted on');
    }
    const eligible = await tx
      .select({ id: contentClaimTargets.id, sha256: contentClaimTargets.sha256 })
      .from(contentClaimTargets)
      .where(
        and(
          eq(contentClaimTargets.claimId, claimId),
          eq(contentClaimTargets.resolution, 'file'),
          isNull(contentClaimTargets.blockedAt),
        ),
      );
    const pages = system
      ? await tx
          .select()
          .from(contentClaimTargets)
          .where(
            and(
              eq(contentClaimTargets.claimId, claimId),
              eq(contentClaimTargets.resolution, 'app_resource'),
              isNull(contentClaimTargets.blockedAt),
            ),
          )
      : [];
    let chosen = eligible;
    if (options.targetIds) {
      const wanted = new Set(options.targetIds);
      chosen = eligible.filter((target) => wanted.has(target.id));
      const refused = [...wanted].filter((id) => !chosen.some((target) => target.id === id));
      if (refused.length > 0) {
        throw new ApiError(
          400,
          'These targets cannot be blocked: they are not this claim’s, name no file, or are already blocked',
          'CONTENT_CLAIM_TARGETS_NOT_BLOCKABLE',
          { targetIds: refused },
        );
      }
    }
    if (chosen.length === 0 && pages.length === 0) {
      throw new ApiError(
        400,
        'Nothing to block: attach the files this claim covers first',
        'CONTENT_CLAIM_NOTHING_TO_BLOCK',
      );
    }
    const hashes = [
      ...new Set(chosen.map((target) => target.sha256).filter((sha): sha is string => !!sha)),
    ].sort();

    const blocked = await blockHashes(tx, claimId, hashes, now);
    if (chosen.length > 0) {
      await tx
        .update(contentClaimTargets)
        .set({ blockedAt: now })
        .where(
          inArray(
            contentClaimTargets.id,
            chosen.map((target) => target.id),
          ),
        );
    }
    // A page of a first-party application: the application is told to restrict it.
    for (const page of pages) {
      if (!page.applicationId || !page.entityType || !page.entityId) continue;
      const directive = await issueDirective(tx, {
        applicationId: page.applicationId,
        action: 'restrict',
        entityType: page.entityType,
        entityId: page.entityId,
        sourceType: 'content_claim',
        sourceId: claimId,
        effectiveAt: now,
      });
      await tx
        .update(contentClaimTargets)
        .set({ blockedAt: now, directiveId: directive.id })
        .where(eq(contentClaimTargets.id, page.id));
      await appendEvent(tx, {
        claimId,
        action: 'directive_issued',
        actorUserId: null,
        details: { targetId: page.id, directiveId: directive.id, entityType: page.entityType },
      });
    }

    const fromState = claim.state;
    if (fromState === entry) {
      await transition(tx, claim, [entry], 'actioned', 'acted on', now);
      await queueNotifications(tx, claimId, 'claim_actioned', { claimant: hasClaimant(claim) });
    }
    const owners = ownersAreTold(claim)
      ? [...new Set(blocked.map((row) => row.ownerUserId).filter((id): id is string => !!id))]
      : [];
    // The owner is told with a statement of reasons (DSA art. 17): what, why, who decided and
    // how to dispute it. It replaces the bare `content_blocked` email.
    const pushes: (() => void)[] = [];
    for (const ownerId of owners) {
      const created = await createStatement(
        claimBlockStatement({
          claimId,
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
      if (created.pushed) pushes.push(created.pushed);
      // A takedown counts against the account it removed content from — once it is confirmed.
      if (system && claim.kind === 'copyright')
        await recordStrike(tx, { userId: ownerId, claimId, now });
    }
    const ownersNotified = owners.length;
    await appendEvent(tx, {
      claimId,
      action: system ? 'auto_validated' : 'targets_blocked',
      actorUserId: options.actorUserId,
      fromState,
      toState: 'actioned',
      note,
      details: {
        targetIds: chosen.map((target) => target.id),
        pages: pages.length,
        hashes: hashes.length,
        filesBlocked: blocked.length,
        accountsNotified: ownersNotified,
        ...(system ? { automated: true } : {}),
      },
    });
    return {
      pushes,
      fileIds: blocked.map((row) => row.id),
      result: {
        targetsBlocked: chosen.length + pages.length,
        hashesBlocked: hashes.length,
        filesBlocked: blocked.length,
        ownersNotified,
      },
    };
  });

  // The pushes of the statements, now that they are committed.
  for (const push of outcome.pushes) push();
  // Off the CDN, now that the status is committed (and every read path
  // already refuses a blocked file). Best effort per file: what fails is
  // retried by the lifecycle sweep's `unpublishTrashed` step.
  for (const file of await findFilesByIds(outcome.fileIds)) {
    await assetService.leaveServing(file);
  }
  logger.info('[ContentClaims] Targets blocked', { claimId, system, ...outcome.result });
  return outcome.result;
}

/**
 * Block targets (all the claim's unblocked file targets, or the ones named):
 * `reviewing → actioned` the first time, and further blocks while `actioned`.
 */
export async function blockClaimTargets(
  claimId: string,
  action: StaffAction & { targetIds?: readonly string[]; note?: string | null },
): Promise<BlockResult> {
  return blockClaimTargetsCore(claimId, {
    system: false,
    actorUserId: action.actorUserId,
    targetIds: action.targetIds,
    note: action.note,
    now: action.now ?? new Date(),
  });
}

/** `received → actioned` by the system: a copyright notice that passed validation (no reviewer). */
export async function blockClaimTargetsAsSystem(
  claimId: string,
  now: Date = new Date(),
): Promise<BlockResult> {
  return blockClaimTargetsCore(claimId, { system: true, actorUserId: null, now });
}

/** `received | reviewing → rejected`, with the reason the claimant is sent. */
export async function rejectContentClaim(
  claimId: string,
  action: StaffAction & { reason: string },
): Promise<void> {
  const now = action.now ?? new Date();
  const reason = cleanNote(action.reason, true);
  await getDb().transaction(async (tx) => {
    const claim = await lockClaim(tx, claimId);
    refuseAutomated(claim);
    await transition(tx, claim, ['received', 'reviewing'], 'rejected', 'rejected', now);
    await appendEvent(tx, {
      claimId,
      action: 'rejected',
      actorUserId: action.actorUserId,
      fromState: claim.state,
      toState: 'rejected',
      note: reason,
    });
    await queueNotifications(tx, claimId, 'claim_rejected', { claimant: hasClaimant(claim) });
  });
}

/**
 * `actioned → counter_noticed`: the owner of the blocked content disputes the
 * claim (received at legal@oxy.so). The claimant is sent the summary staff
 * write — not the owner's identity.
 */
export async function recordCounterNotice(
  claimId: string,
  action: StaffAction & { note: string },
): Promise<void> {
  const now = action.now ?? new Date();
  const note = cleanNote(action.note, true);
  await getDb().transaction(async (tx) => {
    const claim = await lockClaim(tx, claimId);
    refuseAutomated(claim);
    await transition(tx, claim, ['actioned'], 'counter_noticed', 'counter-noticed', now);
    await appendEvent(tx, {
      claimId,
      action: 'counter_notice_recorded',
      actorUserId: action.actorUserId,
      fromState: claim.state,
      toState: 'counter_noticed',
      note,
    });
    await queueNotifications(tx, claimId, 'claim_counter_noticed', {
      claimant: hasClaimant(claim),
    });
  });
}

/** The accounts owning a live row of any of these bytes. */
async function owningAccounts(tx: Transaction, hashes: readonly string[]): Promise<string[]> {
  if (hashes.length === 0) return [];
  const rows = await tx
    .selectDistinct({ ownerUserId: files.ownerUserId })
    .from(files)
    .where(
      and(
        inArray(files.sha256, [...hashes]),
        isNotNull(files.ownerUserId),
        sql`${files.status} <> 'deleted'`,
      ),
    );
  return rows.map((row) => row.ownerUserId).filter((id): id is string => !!id);
}

/**
 * `counter_noticed → reinstated`: this claim's blocks are lifted. Bytes no
 * other claim blocks are served again, from every row that holds them.
 */
export async function reinstateContentClaim(
  claimId: string,
  action: StaffAction & { note?: string | null },
): Promise<{ filesRestored: number }> {
  const now = action.now ?? new Date();
  const note = cleanNote(action.note, false);
  const outcome = await getDb().transaction(async (tx) => {
    const claim = await lockClaim(tx, claimId);
    refuseAutomated(claim);
    await transition(tx, claim, ['counter_noticed'], 'reinstated', 'reinstated', now);
    const hashes = (
      await tx
        .select({ sha256: blockedContentHashes.sha256 })
        .from(blockedContentHashes)
        .where(eq(blockedContentHashes.claimId, claimId))
    ).map((row) => row.sha256);
    await lockContentHashes(tx, hashes);
    await tx.delete(blockedContentHashes).where(eq(blockedContentHashes.claimId, claimId));
    const remaining = await stillBlocked(hashes, tx);
    const freed = hashes.filter((sha256) => !remaining.has(sha256));
    const restored =
      freed.length === 0
        ? []
        : await tx
            .update(files)
            .set({
              status: sql`case when ${files.trashedAt} is null then 'active' else 'trash' end`,
            })
            .where(and(inArray(files.sha256, freed), eq(files.status, 'blocked')))
            .returning({ id: files.id, ownerUserId: files.ownerUserId, status: files.status });
    await recordFileEvents(
      tx,
      'file.unblocked',
      restored.map((row) => row.id),
      { occurredAt: now },
    );
    await tx
      .update(contentClaimTargets)
      .set({ unblockedAt: now })
      .where(
        and(eq(contentClaimTargets.claimId, claimId), isNotNull(contentClaimTargets.blockedAt)),
      );
    await queueNotifications(tx, claimId, 'claim_reinstated', { claimant: hasClaimant(claim) });
    const owners = ownersAreTold(claim)
      ? [...new Set(restored.map((row) => row.ownerUserId).filter((id): id is string => !!id))]
      : [];
    await queueNotifications(tx, claimId, 'content_reinstated', { accountIds: owners });
    await appendEvent(tx, {
      claimId,
      action: 'reinstated',
      actorUserId: action.actorUserId,
      fromState: claim.state,
      toState: 'reinstated',
      note,
      details: {
        hashes: hashes.length,
        stillBlockedByAnotherClaim: hashes.length - freed.length,
        filesRestored: restored.length,
      },
    });
    return {
      activeIds: restored.filter((row) => row.status === 'active').map((row) => row.id),
      restored: restored.length,
    };
  });
  // Served again: back under `public/` for a public file.
  for (const file of await findFilesByIds(outcome.activeIds)) {
    await assetService.enterServing(file);
  }
  logger.info('[ContentClaims] Claim reinstated', { claimId, filesRestored: outcome.restored });
  return { filesRestored: outcome.restored };
}

/** `counter_noticed → upheld`: the blocks stand, for good. */
export async function upholdContentClaim(
  claimId: string,
  action: StaffAction & { note?: string | null },
): Promise<void> {
  const now = action.now ?? new Date();
  const note = cleanNote(action.note, false);
  await getDb().transaction(async (tx) => {
    const claim = await lockClaim(tx, claimId);
    refuseAutomated(claim);
    await transition(tx, claim, ['counter_noticed'], 'upheld', 'upheld', now);
    const hashes = (
      await tx
        .select({ sha256: blockedContentHashes.sha256 })
        .from(blockedContentHashes)
        .where(eq(blockedContentHashes.claimId, claimId))
    ).map((row) => row.sha256);
    await queueNotifications(tx, claimId, 'claim_upheld', { claimant: true });
    await queueNotifications(tx, claimId, 'content_upheld', {
      accountIds: await owningAccounts(tx, hashes),
    });
    await appendEvent(tx, {
      claimId,
      action: 'upheld',
      actorUserId: action.actorUserId,
      fromState: claim.state,
      toState: 'upheld',
      note,
    });
  });
}

/** A note on the trail, in any state. */
export async function addContentClaimNote(
  claimId: string,
  action: StaffAction & { note: string },
): Promise<void> {
  const note = cleanNote(action.note, true);
  await getDb().transaction(async (tx) => {
    await lockClaim(tx, claimId);
    await appendEvent(tx, { claimId, action: 'note_added', actorUserId: action.actorUserId, note });
  });
}

// ---------------------------------------------------------------------------
// The owner's counter-notice (17 U.S.C. § 512(g))
// ---------------------------------------------------------------------------

type CounterNoticeField =
  | 'name'
  | 'address'
  | 'phone'
  | 'email'
  | 'materialDescription'
  | 'materialLocation'
  | 'explanation'
  | 'signature';

function counterNoticeContext(noticeId: string, field: CounterNoticeField): string {
  return `content-claim-counter-notice|${noticeId}|${field}`;
}

export function openCounterNotice(
  noticeId: string,
  field: CounterNoticeField,
  sealed: string,
): string {
  return openSecret(sealed, counterNoticeContext(noticeId, field));
}

/** A counter-notice row past its `expires_at` is erased, swept or not. */
export function counterNoticeNotExpired() {
  return or(
    isNull(contentClaimCounterNotices.expiresAt),
    sql`${contentClaimCounterNotices.expiresAt} > now()`,
  );
}

/** A claim's owners' counter-notices, oldest first, each statement opened (or null once erased). */
async function listCounterNoticeViews(claimId: string): Promise<ContentClaimCounterNoticeView[]> {
  const rows = await getDb()
    .select({
      notice: contentClaimCounterNotices,
      live: sql<boolean>`${contentClaimCounterNotices.expiresAt} is null or ${contentClaimCounterNotices.expiresAt} > now()`,
    })
    .from(contentClaimCounterNotices)
    .where(eq(contentClaimCounterNotices.claimId, claimId))
    .orderBy(asc(contentClaimCounterNotices.createdAt), asc(contentClaimCounterNotices.id));
  return rows.map(({ notice, live }) => ({
    id: notice.id,
    submittedByUserId: notice.submittedByUserId,
    fileIds: notice.fileIds,
    statementVersion: notice.statementVersion,
    statement: live
      ? {
          name: openCounterNotice(notice.id, 'name', notice.nameCiphertext),
          address: openCounterNotice(notice.id, 'address', notice.addressCiphertext),
          phone: openCounterNotice(notice.id, 'phone', notice.phoneCiphertext),
          email: openCounterNotice(notice.id, 'email', notice.emailCiphertext),
          materialDescription: openCounterNotice(
            notice.id,
            'materialDescription',
            notice.materialDescriptionCiphertext,
          ),
          materialLocation: openCounterNotice(
            notice.id,
            'materialLocation',
            notice.materialLocationCiphertext,
          ),
          explanation: openCounterNotice(notice.id, 'explanation', notice.explanationCiphertext),
          signature: openCounterNotice(notice.id, 'signature', notice.signatureCiphertext),
        }
      : null,
    createdAt: notice.createdAt.toISOString(),
  }));
}

/** The claim a counter-notice names is not one this caller may answer — said exactly like no claim. */
function noSuchClaim(): NotFoundError {
  return new NotFoundError('Content claim not found');
}

export interface SubmitCounterNoticeOptions {
  /** The account the session speaks as. */
  subjectUserId: string;
  /** The person operating that session, when it is operated (`resolveOperatorId`). */
  operatorUserId?: string | null;
  now?: Date;
}

/** The caller's blocked files whose bytes `claimId` blocks (all, or those named). */
async function ownersBlockedFiles(
  db: Pick<Transaction, 'select'>,
  claimId: string,
  owners: readonly string[],
  fileIds?: readonly string[],
): Promise<{ id: string; ownerUserId: string }[]> {
  const rows = await db
    .select({ id: files.id, ownerUserId: files.ownerUserId })
    .from(files)
    .where(
      and(
        inArray(files.ownerUserId, [...owners]),
        eq(files.status, 'blocked'),
        inArray(
          files.sha256,
          db
            .select({ sha256: blockedContentHashes.sha256 })
            .from(blockedContentHashes)
            .where(eq(blockedContentHashes.claimId, claimId)),
        ),
        ...(fileIds ? [inArray(files.id, [...fileIds])] : []),
      ),
    )
    .orderBy(asc(files.id));
  return rows.flatMap((row) =>
    row.ownerUserId ? [{ id: row.id, ownerUserId: row.ownerUserId }] : [],
  );
}

/** The pages (targets of a first-party application) of `claimId` whose author is one of `owners`, still restricted. */
async function ownersBlockedPages(
  db: Pick<Transaction, 'select'>,
  claimId: string,
  owners: readonly string[],
): Promise<{ id: string }[]> {
  return db
    .select({ id: contentClaimTargets.id })
    .from(contentClaimTargets)
    .where(
      and(
        eq(contentClaimTargets.claimId, claimId),
        eq(contentClaimTargets.resolution, 'app_resource'),
        inArray(contentClaimTargets.authorUserId, [...owners]),
        isNotNull(contentClaimTargets.blockedAt),
        isNull(contentClaimTargets.unblockedAt),
      ),
    )
    .orderBy(asc(contentClaimTargets.id));
}

/**
 * Which claim the notice answers: the one its `reference` or `claimId` names,
 * else the ONE claim that blocks the bytes of every named file. Anything the
 * caller may not answer — no such claim, a claim blocking none of their files,
 * a file that is not theirs or not blocked — is 404, so a reference or a file
 * id is never an oracle.
 */
async function resolveCounterNoticeClaim(
  input: ContentClaimCounterNotice,
  owners: readonly string[],
): Promise<string> {
  const db = getDb();
  let claimId: string | null = null;
  if (input.reference !== undefined || input.claimId !== undefined) {
    const [row] = await db
      .select({ id: contentClaims.id })
      .from(contentClaims)
      .where(
        and(
          ...(input.reference !== undefined ? [eq(contentClaims.reference, input.reference)] : []),
          ...(input.claimId !== undefined ? [eq(contentClaims.id, input.claimId)] : []),
        ),
      )
      .limit(1);
    if (!row) throw noSuchClaim();
    claimId = row.id;
  }
  if (claimId !== null || input.fileIds === undefined) {
    if (claimId === null) throw noSuchClaim();
    return claimId;
  }

  // Named by files alone: every one must be the caller's, and blocked.
  const fileIds = [...new Set(input.fileIds)];
  const owned = await db
    .select({ id: files.id, sha256: files.sha256 })
    .from(files)
    .where(
      and(
        inArray(files.id, fileIds),
        inArray(files.ownerUserId, [...owners]),
        eq(files.status, 'blocked'),
      ),
    );
  if (owned.length !== fileIds.length) throw noSuchClaim();
  const hashes = [...new Set(owned.map((row) => row.sha256))];
  const claims = await db
    .select({ claimId: blockedContentHashes.claimId })
    .from(blockedContentHashes)
    .where(inArray(blockedContentHashes.sha256, hashes))
    .groupBy(blockedContentHashes.claimId)
    .having(sql`count(distinct ${blockedContentHashes.sha256}) = ${hashes.length}`);
  if (claims.length === 0) throw noSuchClaim();
  if (claims.length > 1) {
    throw new ApiError(
      400,
      'These files were removed after more than one claim. Name the claim by the reference in the email you received.',
      CONTENT_CLAIM_ERROR_CODES.counterNoticeAmbiguous,
    );
  }
  return claims[0].claimId;
}

/**
 * The owner of content a claim took down disputes it (17 U.S.C. § 512(g)(3)).
 *
 * Answers only for files the caller owns — the session's account, or the
 * person operating it — that are `blocked` with bytes on THIS claim's
 * blocklist; anything else is 404, like no claim. Under the claim's row lock:
 * `actioned → counter_noticed` (a claim another owner already answered stays
 * `counter_noticed` and records this notice too; any other state is 409). The
 * notice is SEALED; the trail records `counter_notice_submitted` with the
 * owner as actor; the outbox gets the claimant's copy (§ 512(g)(2)(B)), the
 * owner's confirmation and the staff alert. One per (claim, account): a second
 * is 409 `CONTENT_CLAIM_COUNTER_NOTICE_EXISTS`.
 */
export async function submitCounterNotice(
  input: ContentClaimCounterNotice,
  options: SubmitCounterNoticeOptions,
): Promise<ContentClaimCounterNoticeResponse> {
  const now = options.now ?? new Date();
  const owners = [
    ...new Set([
      options.subjectUserId,
      ...(options.operatorUserId ? [options.operatorUserId] : []),
    ]),
  ];
  const claimId = await resolveCounterNoticeClaim(input, owners);
  const requested = input.fileIds ? [...new Set(input.fileIds)] : undefined;

  try {
    const result = await getDb().transaction(async (tx) => {
      const claim = await lockClaim(tx, claimId);
      // Not answerable by its owners at all: said exactly like no claim.
      if (!ownersAreTold(claim)) throw noSuchClaim();
      // Re-read under the lock: a reinstatement or an owner's delete cannot
      // slip between the check and the record.
      const covered = await ownersBlockedFiles(tx, claimId, owners, requested);
      // Pages the owner wrote (a post) are answerable by the claim's reference, never by file id.
      const coveredPages = requested ? [] : await ownersBlockedPages(tx, claimId, owners);
      if (
        covered.length + coveredPages.length === 0 ||
        (requested && covered.length !== requested.length)
      ) {
        throw noSuchClaim();
      }
      if (claim.state === 'actioned') {
        await transition(tx, claim, ['actioned'], 'counter_noticed', 'disputed', now);
      } else if (claim.state !== 'counter_noticed') {
        throw new ContentClaimStateConflictError(claim.state, 'disputed');
      }

      const id = uuidv7();
      const seal = (field: CounterNoticeField, value: string) =>
        sealSecret(value, counterNoticeContext(id, field));
      await tx.insert(contentClaimCounterNotices).values({
        id,
        claimId,
        submittedByUserId: options.subjectUserId,
        fileIds: covered.map((file) => file.id),
        targetIds: coveredPages.map((page) => page.id),
        statementVersion: COUNTER_NOTICE_STATEMENT_VERSION,
        // An automated copyright claim runs on the statute's clock; any other is handled by a person.
        ...(claim.automated && claim.kind === 'copyright' ? statutoryDates(now) : {}),
        nameCiphertext: seal('name', input.subscriber.name),
        addressCiphertext: seal('address', input.subscriber.address),
        phoneCiphertext: seal('phone', input.subscriber.phone),
        emailCiphertext: seal('email', input.subscriber.email),
        materialDescriptionCiphertext: seal('materialDescription', input.material.description),
        materialLocationCiphertext: seal('materialLocation', input.material.location),
        explanationCiphertext: seal('explanation', input.explanation),
        signatureCiphertext: seal('signature', input.signature),
        createdAt: now,
      });
      await appendEvent(tx, {
        claimId,
        action: 'counter_notice_submitted',
        actorUserId: options.subjectUserId,
        fromState: claim.state,
        toState: 'counter_noticed',
        details: { counterNoticeId: id, files: covered.length },
      });
      const scheduled = claim.automated && claim.kind === 'copyright';
      if (scheduled) {
        const dates = statutoryDates(now);
        await appendEvent(tx, {
          claimId,
          action: 'reinstatement_scheduled',
          actorUserId: null,
          details: {
            counterNoticeId: id,
            reinstateAt: dates.reinstateAt.toISOString(),
            reinstateBy: dates.reinstateBy.toISOString(),
          },
        });
        // The takedown is contested: its strike now waits for the jury, not the 30-day default.
        await contestStrike(tx, {
          userId: options.subjectUserId,
          claimId,
          counterNoticeId: id,
          now,
        });
        // The dispute also goes to a jury; its verdict never moves the dates above.
        await openJuryCase(tx, {
          kind: 'copyright_counter_notice',
          subjectUserId: options.subjectUserId,
          claimId,
          counterNoticeId: id,
          now,
        });
        await appendEvent(tx, {
          claimId,
          action: 'jury_dispute_opened',
          actorUserId: null,
          details: { counterNoticeId: id },
        });
      }
      await tx.insert(contentClaimNotifications).values([
        { claimId, kind: 'claim_counter_notice_copy', recipient: 'claimant', counterNoticeId: id },
        {
          claimId,
          kind: 'counter_notice_received',
          recipient: 'account',
          recipientUserId: options.subjectUserId,
          counterNoticeId: id,
        },
        // Nobody reviews a scheduled notice: only a claim a person handles alerts the staff.
        ...(scheduled
          ? []
          : [
              {
                claimId,
                kind: 'counter_notice_staff' as const,
                recipient: 'staff' as const,
                counterNoticeId: id,
              },
            ]),
      ]);
      logger.info('[ContentClaims] Owner counter-notice received', {
        claimId,
        counterNoticeId: id,
        files: covered.length,
      });
      return {
        response: {
          id,
          reference: claim.reference,
          state: 'counter_noticed' as const,
          fileIds: covered.map((file) => file.id),
        },
        notify: scheduled ? { claimId, userId: options.subjectUserId, noticeId: id } : null,
      };
    });
    if (result.notify) {
      await tellOwner(
        result.notify.claimId,
        result.notify.userId,
        `counter-notice:${result.notify.noticeId}`,
        { type: 'contest_opened' },
      );
    }
    return result.response;
  } catch (error) {
    if (isUniqueViolation(error, 'content_claim_counter_notices_claim_id_submitted_by_key')) {
      throw new ApiError(
        409,
        'You already sent a counter-notice for this claim.',
        CONTENT_CLAIM_ERROR_CODES.counterNoticeExists,
      );
    }
    throw error;
  }
}
