/**
 * Orders from public authorities (DSA art. 9 and 10) — docs/moderation/legal-flows-design.md §2.
 *
 * An order is accepted from an Oxy account whose verified mailbox is on a registered authority
 * (`config/authorityRegistry.ts`), and applied AT ONCE by the system, with nobody reviewing it:
 *
 *  1. the order, its targets and the acknowledgement of receipt (art. 9(4)/10(4)) are written in
 *     ONE transaction, the acknowledgement going to the operator's own verified mailbox;
 *  2. each target is enforced: an Oxy file is restricted in the order's territory (the cloud
 *     Worker answers 451 there), a page of an application (a Mention post) by a directive the
 *     application acknowledges;
 *  3. the person it concerns is told with a statement of reasons that names the authority and the
 *     member state and offers NO jury appeal (redress is before the authority or a court) — unless
 *     the order forbids or delays telling them;
 *  4. when every target is enforced, the effect is confirmed to the authority by email (art. 9(5)).
 *
 * An art. 10 order names one account; the closed set of account data it may get is read through
 * `GET /authority-orders/:id/information` by the operator, and the account is told (art. 10(5))
 * unless the order forbids it.
 *
 * Every step is an append-only event.
 */

import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, or, sql } from '@oxy.so/db/drizzle';
import {
  AUTHORITY_ORDER_ERROR_CODES,
  GEO_RESTRICTION_WORLDWIDE,
  type AuthorityOrderCreate,
  type AuthorityOrderInformation,
  type AuthorityOrderView,
  type StatementOfReasonsCreate,
} from '@oxy.so/contracts';
import { uuidv7 } from '@oxy.so/db';
import {
  type AuthorityEntry,
  emailDomainOf,
  findAuthorityForEmail,
} from '../../config/authorityRegistry';
import { getDb, type Transaction } from '../../config/postgres';
import {
  type AuthorityOrderRow,
  type AuthorityOrderTargetRow,
  authorityOrderEvents,
  authorityOrderTargets,
  authorityOrders,
  files,
  users,
} from '../../db/schema';
import { ApiError, ForbiddenError, NotFoundError } from '../../utils/error';
import { logger } from '../../utils/logger';
import { openSecret, sealSecret } from '../../utils/secretBox';
import { resolveContentUrl } from '../contentClaims/contentClaimUrls';
import {
  missingElementLines,
  missingOrderElements,
  type OrderContent,
} from './authorityOrderElements';
import { loadAuthorityRegistry } from './authorityRegistry.service';
import { evaluateVerification } from './authorityVerification';
import { registerDirectiveAckHandler } from './directiveAcknowledgements';
import { applyGeoRestrictions, recordFileGeoRestrictions } from './fileGeoRestrictions';
import { issueDirective } from './moderationDirectives.service';
import { queueModerationMail } from './moderationMail.service';
import {
  createStatement,
  deliver,
  pushAfterCommit,
  releaseStatementNotice,
} from './statementOfReasons.service';
import { truncate } from './statementText';

const REFERENCE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const REFERENCE_ATTEMPTS = 5;

/** `ORD-XXXX-XXXX`, Crockford base32 (40 random bits). */
export function newOrderReference(): string {
  const chars = [...crypto.randomBytes(8)].map((byte) => REFERENCE_ALPHABET[byte % 32]).join('');
  return `ORD-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

export function contactContext(orderId: string): string {
  return `authority-order|${orderId}|contact`;
}

/** Who is sending: a signed-in account (never a body field). */
export interface AuthorityOperator {
  userId: string;
  email: string | null;
}

export interface OrderOptions {
  /** The hosts the Oxy API answers on, for resolving a URL to an Oxy file. */
  apiHosts: readonly string[];
  registry?: readonly AuthorityEntry[];
  now?: Date;
}

export async function appendOrderEvent(
  tx: Transaction,
  orderId: string,
  type: (typeof authorityOrderEvents.$inferInsert)['type'],
  actorUserId: string | null,
  details?: Record<string, unknown>,
): Promise<void> {
  await tx.insert(authorityOrderEvents).values({
    orderId,
    type,
    actorUserId,
    details: details ? JSON.stringify(details) : null,
  });
}

function geoCountries(order: Pick<AuthorityOrderRow, 'action' | 'territorialScope'>): string[] {
  return order.action === 'remove'
    ? [GEO_RESTRICTION_WORLDWIDE]
    : [...(order.territorialScope ?? [])];
}

function noticeOf(order: AuthorityOrderRow) {
  if (order.userNotice === 'prohibited') return { mode: 'withheld' as const };
  if (order.userNotice === 'delayed' && order.notifyAfter) {
    return { mode: 'delayed' as const, deliverAfter: order.notifyAfter };
  }
  return { mode: 'deliver' as const };
}

// ---------------------------------------------------------------------------
// Intake
// ---------------------------------------------------------------------------

/** Where legal@oxy.so is told an order is waiting for a verification (the existing mail pipeline). */
export const LEGAL_MAILBOX = 'legal@oxy.so';

/** The country Oxy writes for a sender that did not say which member state its authority is in. */
const UNKNOWN_MEMBER_STATE = 'XX';

function kindNotAllowed(): ApiError {
  return new ApiError(
    403,
    'This authority may not send this kind of order.',
    AUTHORITY_ORDER_ERROR_CODES.kindNotAllowed,
  );
}

/** What the sender's mailbox is, for a sender that has none: it cannot be acknowledged, so nothing is accepted. */
function needsMailbox(): ApiError {
  return new ApiError(
    403,
    'Sign in with the official mailbox of your authority: Oxy acknowledges an order at that address.',
    AUTHORITY_ORDER_ERROR_CODES.notRegistered,
  );
}

/** The links an order names, resolved to what Oxy can locate (reads only). */
export async function resolveOrderTargets(urls: readonly string[], apiHosts: readonly string[]) {
  return Promise.all(
    urls.map(async (url) => ({ url, ...(await resolveContentUrl(url, { apiHosts })) })),
  );
}

/** The account an art. 10 order names, if there is one. */
export async function resolveOrderSubject(
  subject: { handle?: string; accountId?: string } | undefined,
): Promise<string | null> {
  if (!subject || (!subject.handle && !subject.accountId)) return null;
  const [account] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(
      subject.accountId
        ? eq(users.id, subject.accountId)
        : eq(users.username, (subject.handle ?? '').replace(/^@/, '').toLowerCase()),
    )
    .limit(1);
  return account?.id ?? null;
}

/** What the elements check reads of the order a sender just sent. */
function contentOf(
  input: {
    kind: AuthorityOrderCreate['kind'];
    legalBasis?: string | null;
    reasons?: string | null;
    redress?: string | null;
    informationRequested?: string | null;
  },
  scope: readonly string[] | null,
  resolved: readonly { resolution: string }[],
  recipient: { named: boolean; found: boolean },
): OrderContent {
  return {
    kind: input.kind,
    legalBasis: input.legalBasis ?? null,
    reasons: input.reasons ?? null,
    territorialScope: scope,
    redress: input.redress ?? null,
    targetsNamed: resolved.length,
    targetsLocatable: resolved.filter((target) => target.resolution !== 'unresolved').length,
    recipientNamed: recipient.named,
    recipientFound: recipient.found,
    informationRequested: input.informationRequested ?? null,
  };
}

function ackParagraphs(
  order: { reference: string; orderReference: string; kind: AuthorityOrderCreate['kind'] },
  state: 'applying' | 'pending_verification' | 'needs_information',
  now: Date,
): string[] {
  const article = order.kind === 'illegal_content' ? 'article 9' : 'article 10';
  const base = [
    'Hello,',
    `Oxy acknowledges receipt of your order ${order.orderReference} under ${article} of the Digital Services Act at ${now.toISOString()}. Our reference is ${order.reference}.`,
  ];
  if (state === 'applying') {
    return [
      ...base,
      'The order is applied automatically, without review. You will be sent a confirmation of its effect.',
    ];
  }
  if (state === 'needs_information') {
    return [
      ...base,
      'The order is NOT applied yet: it does not state everything the Digital Services Act requires. A separate message lists what is missing.',
    ];
  }
  return [
    ...base,
    'The order is NOT applied yet: Oxy is verifying who sent it. Orders are applied only from authorities whose identity Oxy has established, including a call back through the contact the authority publishes. No action is taken on the content and nobody is told until then; you will be told when it is applied.',
  ];
}

/**
 * Accept an order. Idempotent on the sender's authority and the authority's own `orderReference`:
 * sending the same order again answers with the one that exists.
 *
 * Whoever sends it, the order is acknowledged and recorded. It is APPLIED only when it is complete
 * (art. 9(2) / 10(2): `needs_information` otherwise) and its sender is verified
 * (`pending_verification` otherwise): a registered authority's mailbox on its own official domain,
 * and a callback through the authority's published contact.
 */
export async function submitAuthorityOrder(
  input: AuthorityOrderCreate,
  operator: AuthorityOperator,
  options: OrderOptions,
): Promise<AuthorityOrderView> {
  const now = options.now ?? new Date();
  if (!operator.email) throw needsMailbox();
  const registry = options.registry ?? (await loadAuthorityRegistry());
  const authority = findAuthorityForEmail(operator.email, registry);
  if (authority && !authority.orderKinds.includes(input.kind)) throw kindNotAllowed();
  const senderDomain = emailDomainOf(operator.email) ?? '';
  const db = getDb();

  const [existing] = await db
    .select({ id: authorityOrders.id })
    .from(authorityOrders)
    .where(
      and(
        sql`coalesce(${authorityOrders.authorityId}, 'sender:' || ${authorityOrders.senderEmailDomain}) = ${authority?.id ?? `sender:${senderDomain}`}`,
        eq(authorityOrders.orderReference, input.orderReference),
      ),
    )
    .limit(1);
  if (existing) {
    await enforceOrder(existing.id, now);
    return getOrderView(existing.id, operator, { registry: options.registry });
  }

  // Resolve what the order names, outside the transaction (it only reads).
  const resolved = await resolveOrderTargets(input.targets, options.apiHosts);
  const subjectUserId =
    input.kind === 'information' ? await resolveOrderSubject(input.subject) : null;
  const scope =
    input.kind === 'illegal_content'
      ? input.action === 'remove'
        ? [GEO_RESTRICTION_WORLDWIDE]
        : (input.territorialScope ?? null)
      : (input.territorialScope ?? null);
  const missing = missingOrderElements(
    contentOf(input, scope, resolved, {
      named: Boolean(input.subject?.handle || input.subject?.accountId),
      found: subjectUserId !== null,
    }),
  );
  const verification = evaluateVerification({
    senderEmail: operator.email,
    authority,
    eidasSignatureValid: false,
    callbackConfirmedAt: authority?.callbackConfirmedAt ?? null,
  });
  const state: 'applying' | 'pending_verification' | 'needs_information' =
    missing.length > 0
      ? 'needs_information'
      : verification.verified
        ? 'applying'
        : 'pending_verification';
  const authorityName =
    authority?.name ?? input.issuingAuthority?.name ?? `Unverified sender (${senderDomain})`;
  const memberState =
    authority?.memberState ?? input.issuingAuthority?.country ?? UNKNOWN_MEMBER_STATE;

  for (let attempt = 1; ; attempt += 1) {
    const id = uuidv7();
    const reference = newOrderReference();
    try {
      await db.transaction(async (tx) => {
        await tx.insert(authorityOrders).values({
          id,
          reference,
          kind: input.kind,
          authorityId: authority?.id ?? null,
          authorityName,
          memberState,
          submittedByUserId: operator.userId,
          contactEmailCiphertext: sealSecret(operator.email ?? '', contactContext(id)),
          orderReference: input.orderReference,
          legalBasis: input.legalBasis ?? null,
          reasons: input.reasons ?? null,
          redressInformation: input.redress ?? null,
          missingElements: missing,
          issuedAt: input.issuedAt ? new Date(input.issuedAt) : null,
          receivedAt: now,
          deadlineAt: input.deadlineAt ? new Date(input.deadlineAt) : null,
          territorialScope: scope,
          action: input.action,
          worldwideJustification:
            input.action === 'remove' ? (input.worldwideJustification ?? null) : null,
          userNotice: input.userNotice.mode,
          notifyAfter: input.userNotice.notifyAfter ? new Date(input.userNotice.notifyAfter) : null,
          informationSubjectUserId: subjectUserId,
          informationRequested: input.informationRequested ?? null,
          senderEmailDomain: senderDomain,
          verificationStatus: verification.status,
          senderDomainOfficial: verification.senderDomainOfficial,
          senderDomainMatchesAuthority: verification.senderDomainMatchesAuthority,
          ...(verification.verified && authority?.callbackConfirmedAt && authority.contactUrl
            ? {
                callbackConfirmedAt: authority.callbackConfirmedAt,
                callbackConfirmedBy: 'registry:authority-callback',
                callbackContactUrl: authority.contactUrl,
                callbackContactSource: 'registry' as const,
              }
            : {}),
          state,
          createdAt: now,
          updatedAt: now,
        });
        if (resolved.length > 0) {
          await tx.insert(authorityOrderTargets).values(
            resolved.map((target) => ({
              orderId: id,
              url: target.url,
              resolution: target.resolution,
              fileId: target.resolution === 'file' ? target.fileId : null,
              applicationId: target.resolution === 'app_resource' ? target.applicationId : null,
              entityType: target.resolution === 'app_resource' ? target.entityType : null,
              entityId: target.resolution === 'app_resource' ? target.entityId : null,
              ...(target.resolution === 'unresolved'
                ? {
                    enforcedAt: now,
                    note: 'No Oxy file or registered application page matches this link.',
                  }
                : {}),
            })),
          );
        }
        await appendOrderEvent(tx, id, 'received', operator.userId, {
          kind: input.kind,
          targets: resolved.length,
          resolved: resolved.filter((target) => target.resolution !== 'unresolved').length,
          senderDomain,
          knownAuthority: authority !== null,
        });
        const order = { reference, orderReference: input.orderReference, kind: input.kind };
        await queueModerationMail(tx, {
          purpose: 'authority_order_acknowledgement',
          subject: `Receipt of order ${input.orderReference} (${reference})`,
          paragraphs: ackParagraphs(order, state, now),
          subjectType: 'authority_order',
          subjectRefId: id,
          toAddress: operator.email ?? '',
        });
        await appendOrderEvent(tx, id, 'acknowledged', null);
        if (missing.length > 0) {
          await queueNeedsInformationMail(tx, id, order, missing);
          await appendOrderEvent(tx, id, 'needs_information', null, { missing });
        }
        if (!verification.verified) {
          await queueLegalNotice(tx, {
            orderId: id,
            reference,
            orderReference: input.orderReference,
            kind: input.kind,
            claimedAuthority: authorityName,
            claimedCountry: memberState,
            senderDomain,
            registeredAuthority: authority,
            verificationStatus: verification.status,
            senderDomainOfficial: verification.senderDomainOfficial,
            missing,
          });
          await appendOrderEvent(tx, id, 'pending_verification', null, {
            status: verification.status,
            senderDomainOfficial: verification.senderDomainOfficial,
            matchesAuthority: verification.senderDomainMatchesAuthority,
          });
          await appendOrderEvent(tx, id, 'legal_notified', null);
        }
      });
      logger.info('[AuthorityOrders] Order received', {
        orderId: id,
        kind: input.kind,
        state,
        authority: authority?.id ?? null,
        verification: verification.status,
        missing: missing.length,
      });
      if (state === 'applying') await enforceOrder(id, now);
      return getOrderView(id, operator, { registry: options.registry });
    } catch (error) {
      if (
        attempt < REFERENCE_ATTEMPTS &&
        (error as { constraint_name?: string; constraint?: string })?.constraint ===
          'authority_orders_reference_key'
      ) {
        continue;
      }
      throw error;
    }
  }
}

/** The automatic reply that lists exactly what an order is missing. */
export async function queueNeedsInformationMail(
  tx: Transaction,
  orderId: string,
  order: { reference: string; orderReference: string; kind: AuthorityOrderCreate['kind'] },
  missing: readonly string[],
): Promise<void> {
  const [row] = await tx
    .select({ ciphertext: authorityOrders.contactEmailCiphertext })
    .from(authorityOrders)
    .where(eq(authorityOrders.id, orderId))
    .limit(1);
  if (!row) return;
  await queueModerationMail(tx, {
    purpose: 'authority_order_needs_information',
    subject: `Order ${order.orderReference} is incomplete (${order.reference})`,
    paragraphs: [
      'Hello,',
      `Your order ${order.orderReference} (our reference ${order.reference}) cannot be applied yet: it does not state everything the Digital Services Act requires. It is missing:`,
      missingElementLines(missing).join('\n'),
      `Nothing was done and nobody was told. Send the missing elements to POST /authority-orders/${orderId}/supplement of the Oxy API, signed in with the account that sent the order; the order then resumes by itself.`,
    ],
    subjectType: 'authority_order',
    subjectRefId: orderId,
    toAddress: openSecret(row.ciphertext, contactContext(orderId)),
  });
}

/** Tell legal@oxy.so, through the existing mail pipeline, that an order waits for a verification. */
export async function queueLegalNotice(
  tx: Transaction,
  input: {
    orderId: string;
    reference: string;
    orderReference: string;
    kind: AuthorityOrderCreate['kind'];
    claimedAuthority: string;
    claimedCountry: string;
    senderDomain: string;
    registeredAuthority: AuthorityEntry | null;
    verificationStatus: string;
    senderDomainOfficial: boolean;
    missing: readonly string[];
  },
): Promise<void> {
  const known = input.registeredAuthority;
  await queueModerationMail(tx, {
    purpose: 'authority_order_legal_notice',
    subject: `Authority order ${input.reference} is waiting for verification`,
    paragraphs: [
      `An order (${input.kind === 'illegal_content' ? 'art. 9' : 'art. 10'}, the authority's reference ${input.orderReference}, ours ${input.reference}) arrived and is NOT applied.`,
      `Sender: mailbox domain ${input.senderDomain}${input.senderDomainOfficial ? ' (an official government domain)' : ' (not recognised as an official government domain)'}. Claimed authority: ${input.claimedAuthority} (${input.claimedCountry}).`,
      known
        ? `The domain belongs to the registered authority ${known.name}. ${known.callbackConfirmedAt ? 'A callback was already recorded for it.' : `No callback is recorded yet: call it back through its published contact (${known.contactUrl ?? 'its registry entry'}) and record it with POST /authority-orders/internal/${input.orderId}/callback.`}`
        : `Oxy does not know this authority. If it is genuine, register it with POST /authority-orders/internal/authorities (its published contact page and its own mailbox domains), call it back through that contact, then record it with POST /authority-orders/internal/${input.orderId}/callback. If it is not, POST /authority-orders/internal/${input.orderId}/reject.`,
      input.missing.length > 0
        ? `The order also lacks: ${input.missing.join(', ')} (the sender was told).`
        : 'The order states everything art. 9(2) / 10(2) requires.',
      'No staff review the order itself: this is the verification of who sent it. It is applied automatically once the sender is verified.',
    ],
    subjectType: 'authority_order',
    subjectRefId: input.orderId,
    toAddress: LEGAL_MAILBOX,
  });
}

// ---------------------------------------------------------------------------
// Enforcement
// ---------------------------------------------------------------------------

function orderStatement(
  order: AuthorityOrderRow,
  input: {
    userId: string;
    entityType: string;
    entityId: string;
    fileIds: string[];
    summary: string;
    suffix: string;
  },
): StatementOfReasonsCreate {
  const worldwide = order.action === 'remove';
  return {
    idempotencyKey: `authority-order:${order.id}:${input.suffix}`.slice(0, 200),
    subjectUserId: input.userId,
    restrictionType: worldwide ? 'content_removed' : 'content_geo_restricted',
    trigger: 'authority_order',
    decisionBasis: 'authority',
    detectionAutomated: false,
    decisionAutomated: false,
    ground: {
      kind: 'illegal_content',
      code: 'authority.dsa_art9',
      legal: truncate(
        `${order.legalBasis} — order ${order.orderReference} of ${order.authorityName} (${order.memberState}), received under article 9 of the Digital Services Act.`,
        1000,
      ),
    },
    facts: truncate(
      `${order.authorityName} (${order.memberState}) ordered Oxy to act against this content. The authority gave these reasons: ${order.reasons}`,
      2000,
    ),
    content: {
      entityType: input.entityType,
      entityId: input.entityId,
      fileIds: input.fileIds.slice(0, 50),
      summary: truncate(input.summary, 500),
    },
    territorialScope: worldwide ? null : [...(order.territorialScope ?? [])],
    expiresAt: null,
    contest: { kind: 'authority_redress', handler: 'oxy' },
    sourceType: 'authority_order',
    sourceId: order.id,
    language: 'en',
  } as StatementOfReasonsCreate;
}

/**
 * Carry out every target of an order that is not yet carried out, then confirm its effect when none
 * is left. Idempotent and resumable: the sweep calls it for orders interrupted half-way.
 */
export async function enforceOrder(orderId: string, now: Date = new Date()): Promise<void> {
  const db = getDb();
  const [order] = await db
    .select()
    .from(authorityOrders)
    .where(eq(authorityOrders.id, orderId))
    .limit(1);
  // Only an order that is complete AND whose sender is verified is carried out.
  if (!order || order.state !== 'applying') return;
  if (order.kind === 'information') {
    await applyInformationOrder(order, now);
    return;
  }
  const targets = await db
    .select()
    .from(authorityOrderTargets)
    .where(
      and(eq(authorityOrderTargets.orderId, orderId), isNull(authorityOrderTargets.enforcedAt)),
    )
    .orderBy(asc(authorityOrderTargets.createdAt), asc(authorityOrderTargets.id));
  for (const target of targets) {
    try {
      if (target.resolution === 'file') await enforceFileTarget(order, target, now);
      else if (target.resolution === 'app_resource') await issueTargetDirective(order, target, now);
    } catch (error) {
      logger.error(
        '[AuthorityOrders] A target could not be enforced; the sweep retries',
        error instanceof Error ? error : new Error(String(error)),
        { orderId, targetId: target.id },
      );
    }
  }
  await finalizeIfDone(orderId, now);
}

async function enforceFileTarget(
  order: AuthorityOrderRow,
  target: AuthorityOrderTargetRow,
  now: Date,
): Promise<void> {
  if (!target.fileId) return;
  const pushes: (() => void)[] = [];
  const restricted = await getDb().transaction(async (tx) => {
    const [file] = await tx
      .select({ sha256: files.sha256 })
      .from(files)
      .where(eq(files.id, target.fileId as string))
      .limit(1);
    // The bytes, wherever they are stored: the same image under another owner is the same content.
    const copies = file
      ? await tx
          .select({
            id: files.id,
            ownerUserId: files.ownerUserId,
            originalName: files.originalName,
          })
          .from(files)
          .where(and(eq(files.sha256, file.sha256), inArray(files.status, ['active', 'trash'])))
      : [];
    await recordFileGeoRestrictions(tx, {
      fileIds: copies.map((copy) => copy.id),
      countries: geoCountries(order),
      sourceType: 'authority_order',
      sourceId: order.id,
    });
    let statementId: string | null = null;
    for (const owner of new Set(
      copies.map((copy) => copy.ownerUserId).filter((id): id is string => !!id),
    )) {
      const owned = copies.filter((copy) => copy.ownerUserId === owner);
      const created = await createStatement(
        orderStatement(order, {
          userId: owner,
          entityType: 'file',
          entityId: owned[0]?.id ?? target.fileId ?? '',
          fileIds: owned.map((copy) => copy.id),
          summary: owned
            .map((copy) => copy.originalName || `File ${copy.id}`)
            .slice(0, 5)
            .join(', '),
          suffix: `file:${owned[0]?.id}`,
        }),
        {
          sourceApplicationId: null,
          internal: true,
          authority: { name: order.authorityName, memberState: order.memberState },
          notice: noticeOf(order),
          now,
        },
        tx,
      );
      if (created.pushed) pushes.push(created.pushed);
      statementId ??= created.id;
      if (order.userNotice !== 'allowed') {
        await appendOrderEvent(tx, order.id, 'user_notice_withheld', null, {
          mode: order.userNotice,
        });
      } else {
        await appendOrderEvent(tx, order.id, 'user_notified', null, { statementId: created.id });
      }
    }
    await tx
      .update(authorityOrderTargets)
      .set({ enforcedAt: now, statementId })
      .where(
        and(eq(authorityOrderTargets.id, target.id), isNull(authorityOrderTargets.enforcedAt)),
      );
    return copies.map((copy) => copy.id);
  });
  for (const push of pushes) push();
  await applyGeoRestrictions(restricted, now);
}

async function issueTargetDirective(
  order: AuthorityOrderRow,
  target: AuthorityOrderTargetRow,
  now: Date,
): Promise<void> {
  if (target.directiveId || !target.applicationId || !target.entityType || !target.entityId) return;
  await getDb().transaction(async (tx) => {
    const [claimed] = await tx
      .select({ directiveId: authorityOrderTargets.directiveId })
      .from(authorityOrderTargets)
      .where(eq(authorityOrderTargets.id, target.id))
      .for('update');
    if (claimed?.directiveId) return;
    const worldwide = order.action === 'remove';
    const directive = await issueDirective(tx, {
      applicationId: target.applicationId as string,
      action: worldwide ? 'restrict' : 'geo_restrict',
      entityType: target.entityType as string,
      entityId: target.entityId as string,
      scopeCountries: worldwide ? null : order.territorialScope,
      sourceType: 'authority_order',
      sourceId: order.id,
      effectiveAt: now,
    });
    await tx
      .update(authorityOrderTargets)
      .set({ directiveId: directive.id })
      .where(eq(authorityOrderTargets.id, target.id));
    await appendOrderEvent(tx, order.id, 'directive_issued', null, {
      targetId: target.id,
      directiveId: directive.id,
    });
  });
}

/** When every target is carried out: the order is applied, and its effect is confirmed to the authority. */
async function finalizeIfDone(orderId: string, now: Date): Promise<void> {
  await getDb().transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(authorityOrders)
      .where(eq(authorityOrders.id, orderId))
      .for('update');
    if (!order || (order.state !== 'applying' && order.state !== 'received')) return;
    const targets = await tx
      .select()
      .from(authorityOrderTargets)
      .where(eq(authorityOrderTargets.orderId, orderId))
      .orderBy(asc(authorityOrderTargets.createdAt), asc(authorityOrderTargets.id));
    if (targets.some((target) => target.enforcedAt === null)) return;
    await tx
      .update(authorityOrders)
      .set({ state: 'confirmed', appliedAt: now, confirmedAt: now, updatedAt: now })
      .where(eq(authorityOrders.id, orderId));
    await appendOrderEvent(tx, orderId, 'applied', null);
    const lines = targets.map((target) =>
      target.note
        ? `- ${target.url}: not applied — ${target.note}`
        : `- ${target.url}: ${order.action === 'remove' ? 'removed everywhere' : `restricted in ${(order.territorialScope ?? []).join(', ')}`}`,
    );
    const late = order.deadlineAt && now > order.deadlineAt;
    await queueModerationMail(tx, {
      purpose: 'authority_order_effect',
      subject: `Effect of order ${order.orderReference} (${order.reference})`,
      paragraphs: [
        'Hello,',
        `Oxy confirms the effect of your order ${order.orderReference} (our reference ${order.reference}), received ${order.receivedAt.toISOString()} and carried out ${now.toISOString()}${late ? ' — after the deadline the order gave' : ''}:`,
        lines.join('\n'),
        order.userNotice === 'allowed'
          ? 'The person concerned was told of the order and its effect (art. 9(5)).'
          : order.userNotice === 'prohibited'
            ? 'As the order forbids it, the person concerned was not told. Tell us if that changes: the sender of the order can release the notice.'
            : `As the order asks, the person concerned will be told after ${order.notifyAfter?.toISOString()}.`,
      ],
      subjectType: 'authority_order',
      subjectRefId: orderId,
      toAddress: openSecret(order.contactEmailCiphertext, contactContext(order.id)),
    });
    await appendOrderEvent(tx, orderId, 'effect_confirmed', null, { late: Boolean(late) });
  });
}

// ---------------------------------------------------------------------------
// What an application's acknowledgement completes
// ---------------------------------------------------------------------------

registerDirectiveAckHandler('authority_order', async (tx, acknowledged) => {
  const { directive, ack, afterCommit } = acknowledged;
  const now = new Date();
  const [target] = await tx
    .select()
    .from(authorityOrderTargets)
    .where(eq(authorityOrderTargets.directiveId, directive.id))
    .limit(1);
  if (!target) return;
  const [order] = await tx
    .select()
    .from(authorityOrders)
    .where(eq(authorityOrders.id, target.orderId))
    .for('update');
  if (!order) return;
  await appendOrderEvent(tx, order.id, 'directive_acked', null, {
    targetId: target.id,
    outcome: ack.outcome,
  });
  if (ack.outcome === 'not_found') {
    await tx
      .update(authorityOrderTargets)
      .set({ enforcedAt: now, note: 'The application holds no such content.' })
      .where(eq(authorityOrderTargets.id, target.id));
  } else {
    const fileIds = [...new Set(ack.files.map((file) => file.fileId))];
    const named = fileIds.length
      ? await tx.select({ id: files.id }).from(files).where(inArray(files.id, fileIds))
      : [];
    await recordFileGeoRestrictions(tx, {
      fileIds: named.map((file) => file.id),
      countries: geoCountries(order),
      sourceType: 'authority_order',
      sourceId: order.id,
    });
    if (named.length > 0) {
      afterCommit.push(async () => {
        await applyGeoRestrictions(
          named.map((file) => file.id),
          now,
        );
      });
    }
    const authorId = ack.author?.userId ?? null;
    let statementId: string | null = null;
    if (authorId) {
      const created = await createStatement(
        orderStatement(order, {
          userId: authorId,
          entityType: directive.entityType,
          entityId: directive.entityId,
          fileIds: named.map((file) => file.id),
          summary: `Your ${directive.entityType} on an Oxy application`,
          suffix: `page:${directive.entityType}:${directive.entityId}`,
        }),
        {
          sourceApplicationId: null,
          internal: true,
          authority: { name: order.authorityName, memberState: order.memberState },
          notice: noticeOf(order),
          contentApplicationId: directive.applicationId,
          now,
        },
        tx,
      );
      statementId = created.id;
      await tx.execute(
        sql`update moderation_directives set statement_id = ${created.id} where id = ${directive.id} and statement_id is null`,
      );
      await appendOrderEvent(
        tx,
        order.id,
        order.userNotice === 'allowed' ? 'user_notified' : 'user_notice_withheld',
        null,
        { statementId: created.id },
      );
    }
    await tx
      .update(authorityOrderTargets)
      .set({ enforcedAt: now, authorUserId: authorId, statementId })
      .where(eq(authorityOrderTargets.id, target.id));
  }
  afterCommit.push(() => finalizeIfDone(order.id, new Date()));
});

// ---------------------------------------------------------------------------
// Art. 10: information orders
// ---------------------------------------------------------------------------

async function applyInformationOrder(order: AuthorityOrderRow, now: Date): Promise<void> {
  const notified = await getDb().transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(authorityOrders)
      .where(eq(authorityOrders.id, order.id))
      .for('update');
    if (!locked || locked.state === 'confirmed') return null;
    await tx
      .update(authorityOrders)
      .set({ state: 'confirmed', appliedAt: now, confirmedAt: now, updatedAt: now })
      .where(eq(authorityOrders.id, order.id));
    await appendOrderEvent(tx, order.id, 'applied', null);
    let pushTo: { userId: string; push: Awaited<ReturnType<typeof deliver>>['push'] } | null = null;
    await queueModerationMail(tx, {
      purpose: 'authority_order_effect',
      subject: `Information for order ${order.orderReference} (${order.reference})`,
      paragraphs: [
        'Hello,',
        `Oxy confirms your information order ${order.orderReference} (our reference ${order.reference}). The information Oxy holds that the order can be answered with is available to you, signed in with the account that sent the order, at GET /authority-orders/${order.id}/information of the Oxy API.`,
        'It is a closed set: the account id, its handle, the date it was created, its status and its email address. Oxy does not store IP addresses.',
        order.userNotice === 'allowed'
          ? 'The person concerned was told (art. 10(5)).'
          : order.userNotice === 'prohibited'
            ? 'As the order forbids it, the person concerned was not told.'
            : `As the order asks, the person concerned will be told after ${order.notifyAfter?.toISOString()}.`,
      ],
      subjectType: 'authority_order',
      subjectRefId: order.id,
      toAddress: openSecret(order.contactEmailCiphertext, contactContext(order.id)),
    });
    await appendOrderEvent(tx, order.id, 'effect_confirmed', null);
    if (order.informationSubjectUserId) {
      if (order.userNotice === 'prohibited') {
        await appendOrderEvent(tx, order.id, 'user_notice_withheld', null, { mode: 'prohibited' });
      } else {
        const outcome = informationNotice(order);
        const delivered = await deliver(tx, {
          userId: order.informationSubjectUserId,
          statementId: order.id,
          entityId: `authority-order:${order.id}`,
          reference: order.reference,
          title: 'An authority asked Oxy for information about your account',
          message: truncate(
            `${order.authorityName} (${order.memberState}) sent Oxy an order for information about your account (${order.reference}). Open to read what it is.`,
            500,
          ),
          url: `https://oxy.so/transparency/statements/${encodeURIComponent(order.reference)}`,
          email: { ...outcome, purpose: 'authority_order_user_notice' },
          ...(order.userNotice === 'delayed' && order.notifyAfter
            ? { sendAfter: order.notifyAfter }
            : {}),
        });
        pushTo = { userId: order.informationSubjectUserId, push: delivered.push };
        await appendOrderEvent(tx, order.id, 'user_notified', null, {
          delayed: order.userNotice === 'delayed',
        });
      }
    }
    return pushTo;
  });
  if (notified) pushAfterCommit(notified.userId, notified.push);
}

function informationNotice(order: AuthorityOrderRow): { subject: string; paragraphs: string[] } {
  return {
    subject: `An authority asked Oxy for information about your account (${order.reference})`,
    paragraphs: [
      'Hi,',
      `${order.authorityName} (${order.memberState}) sent Oxy an order under article 10 of the Digital Services Act asking for information about your account (our reference ${order.reference}, the authority's reference ${order.orderReference}). The order's legal basis: ${order.legalBasis}`,
      'Oxy provided the account data the order can be answered with: your account id, handle, the date the account was created, its status and your email address. Oxy does not hold your IP address.',
      `You can challenge the order before ${order.authorityName} or a competent court in ${order.memberState}. Oxy cannot review it.`,
    ],
  };
}

/** The closed set of account data an art. 10 order is answered with. Logged as an event each time. */
export async function readOrderInformation(
  orderId: string,
  operator: AuthorityOperator,
  options: { registry?: readonly AuthorityEntry[] } = {},
): Promise<AuthorityOrderInformation> {
  const order = await ownOrder(orderId, operator, options.registry);
  if (order.kind !== 'information' || !order.informationSubjectUserId) {
    throw new NotFoundError('No information for this order');
  }
  const [account] = await getDb()
    .select({
      id: users.id,
      username: users.username,
      email: users.email,
      createdAt: users.createdAt,
      accountStatus: users.accountStatus,
    })
    .from(users)
    .where(eq(users.id, order.informationSubjectUserId))
    .limit(1);
  if (!account) throw new NotFoundError('The account no longer exists');
  await getDb().transaction((tx) =>
    appendOrderEvent(tx, order.id, 'information_provided', operator.userId, {
      fields: ['accountId', 'username', 'email', 'createdAt', 'accountStatus'],
    }),
  );
  return {
    accountId: account.id,
    username: account.username,
    email: account.email,
    accountCreatedAt: account.createdAt.toISOString(),
    accountStatus: account.accountStatus,
  };
}

// ---------------------------------------------------------------------------
// Reads and the notice release
// ---------------------------------------------------------------------------

/**
 * Whether `operator` may read and act on `order`: they sent it, or they are of the authority that
 * did (the same registered authority — or, while its sender is unknown, the same mailbox domain).
 */
function operatorOwns(
  order: AuthorityOrderRow,
  operator: AuthorityOperator,
  authority: AuthorityEntry | null,
): boolean {
  if (order.submittedByUserId === operator.userId) return true;
  if (authority && order.authorityId === authority.id) return true;
  const domain = operator.email ? emailDomainOf(operator.email) : null;
  return order.authorityId === null && domain !== null && order.senderEmailDomain === domain;
}

/** The order, if the operator may act on it; 404 otherwise, said exactly like no order. */
export async function ownOrder(
  orderId: string,
  operator: AuthorityOperator,
  registry?: readonly AuthorityEntry[],
): Promise<AuthorityOrderRow> {
  const [order] = await getDb()
    .select()
    .from(authorityOrders)
    .where(eq(authorityOrders.id, orderId))
    .limit(1);
  if (!order) throw new NotFoundError('Order not found');
  const authority = findAuthorityForEmail(
    operator.email,
    registry ?? (await loadAuthorityRegistry()),
  );
  if (!operatorOwns(order, operator, authority)) throw new NotFoundError('Order not found');
  return order;
}

export async function getOrderView(
  orderId: string,
  operator: AuthorityOperator,
  options: { registry?: readonly AuthorityEntry[] } = {},
): Promise<AuthorityOrderView> {
  const order = await ownOrder(orderId, operator, options.registry);
  const db = getDb();
  const targets = await db
    .select()
    .from(authorityOrderTargets)
    .where(eq(authorityOrderTargets.orderId, order.id))
    .orderBy(asc(authorityOrderTargets.createdAt), asc(authorityOrderTargets.id));
  const events = await db
    .select({ type: authorityOrderEvents.type, at: authorityOrderEvents.createdAt })
    .from(authorityOrderEvents)
    .where(eq(authorityOrderEvents.orderId, order.id))
    .orderBy(asc(authorityOrderEvents.createdAt), asc(authorityOrderEvents.id));
  return {
    id: order.id,
    reference: order.reference,
    kind: order.kind,
    orderReference: order.orderReference,
    state: order.state,
    action: order.action,
    territorialScope: order.territorialScope ?? [],
    userNotice: order.userNotice,
    receivedAt: order.receivedAt.toISOString(),
    deadlineAt: order.deadlineAt?.toISOString() ?? null,
    appliedAt: order.appliedAt?.toISOString() ?? null,
    confirmedAt: order.confirmedAt?.toISOString() ?? null,
    withinDeadline:
      order.deadlineAt && order.confirmedAt ? order.confirmedAt <= order.deadlineAt : null,
    missing: order.missingElements,
    verification: {
      status: order.verificationStatus,
      senderDomain: order.senderEmailDomain,
      senderDomainOfficial: order.senderDomainOfficial,
      senderDomainMatchesAuthority: order.senderDomainMatchesAuthority,
      eidasSignatureValid: order.eidasSignatureValid,
      callbackConfirmed: order.callbackConfirmedAt !== null,
      callbackContactSource: order.callbackContactSource,
    },
    targets: targets.map((target) => ({
      id: target.id,
      url: target.url,
      resolution: target.resolution,
      enforcedAt: target.enforcedAt?.toISOString() ?? null,
      note: target.note,
    })),
    events: events.map((event) => ({ type: event.type, at: event.at.toISOString() })),
  };
}

/** The orders the operator may act on, newest first. */
export async function listOrderViews(
  operator: AuthorityOperator,
  options: { limit: number; registry?: readonly AuthorityEntry[] },
): Promise<AuthorityOrderView[]> {
  const authority = findAuthorityForEmail(
    operator.email,
    options.registry ?? (await loadAuthorityRegistry()),
  );
  const domain = operator.email ? emailDomainOf(operator.email) : null;
  const rows = await getDb()
    .select({ id: authorityOrders.id })
    .from(authorityOrders)
    .where(
      or(
        eq(authorityOrders.submittedByUserId, operator.userId),
        authority ? eq(authorityOrders.authorityId, authority.id) : undefined,
        domain
          ? and(isNull(authorityOrders.authorityId), eq(authorityOrders.senderEmailDomain, domain))
          : undefined,
      ),
    )
    .orderBy(desc(authorityOrders.receivedAt), desc(authorityOrders.id))
    .limit(options.limit);
  return Promise.all(
    rows.map((row) => getOrderView(row.id, operator, { registry: options.registry })),
  );
}

/**
 * The authority lifts its prohibition (or delay) on telling the person: the statements held back are
 * delivered now. Idempotent.
 */
export async function releaseOrderNotice(
  orderId: string,
  operator: AuthorityOperator,
  options: { registry?: readonly AuthorityEntry[]; now?: Date } = {},
): Promise<{ released: number }> {
  const order = await ownOrder(orderId, operator, options.registry);
  const now = options.now ?? new Date();
  if (order.userNotice === 'allowed') return { released: 0 };
  const targets = await getDb()
    .select({ statementId: authorityOrderTargets.statementId })
    .from(authorityOrderTargets)
    .where(eq(authorityOrderTargets.orderId, order.id));
  let released = 0;
  for (const target of targets) {
    if (target.statementId && (await releaseStatementNotice(target.statementId, now)))
      released += 1;
  }
  if (
    order.kind === 'information' &&
    order.informationSubjectUserId &&
    order.userNotice === 'prohibited'
  ) {
    const outcome = informationNotice(order);
    const delivered = await getDb().transaction((tx) =>
      deliver(tx, {
        userId: order.informationSubjectUserId as string,
        statementId: order.id,
        entityId: `authority-order:${order.id}`,
        reference: order.reference,
        title: 'An authority asked Oxy for information about your account',
        message: truncate(
          `${order.authorityName} (${order.memberState}) sent Oxy an order for information about your account (${order.reference}).`,
          500,
        ),
        url: `https://oxy.so/transparency/statements/${encodeURIComponent(order.reference)}`,
        email: { ...outcome, purpose: 'authority_order_user_notice' },
      }),
    );
    pushAfterCommit(order.informationSubjectUserId, delivered.push);
    released += 1;
  }
  await getDb().transaction(async (tx) => {
    await tx
      .update(authorityOrders)
      .set({ userNotice: 'allowed', notifyAfter: null, updatedAt: now })
      .where(eq(authorityOrders.id, order.id));
    await appendOrderEvent(tx, order.id, 'user_notice_released', operator.userId, { released });
  });
  return { released };
}

/** The sweep: orders still being carried out (an interrupted enforcement, an application that has not answered yet). */
export async function resumeOpenOrders(now: Date, limit = 25): Promise<number> {
  const open = await getDb()
    .select({ id: authorityOrders.id })
    .from(authorityOrders)
    .where(inArray(authorityOrders.state, ['received', 'applying']))
    .orderBy(asc(authorityOrders.updatedAt))
    .limit(limit);
  for (const order of open) await enforceOrder(order.id, now);
  return open.length;
}
