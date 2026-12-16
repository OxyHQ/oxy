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
import { and, asc, desc, eq, inArray, isNull, sql } from '@oxy.so/db/drizzle';
import {
  AUTHORITY_ORDER_ERROR_CODES,
  GEO_RESTRICTION_WORLDWIDE,
  type AuthorityOrderCreate,
  type AuthorityOrderInformation,
  type AuthorityOrderView,
  type StatementOfReasonsCreate,
} from '@oxy.so/contracts';
import { uuidv7 } from '@oxy.so/db';
import { type AuthorityEntry, findAuthorityForEmail } from '../../config/authorityRegistry';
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
import { loadIntakeRegistry } from './authorityRegistry.service';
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

function contactContext(orderId: string): string {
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

async function appendOrderEvent(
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

function authorityOf(
  operator: AuthorityOperator,
  registry: readonly AuthorityEntry[],
): AuthorityEntry {
  const entry = findAuthorityForEmail(operator.email, registry);
  if (!entry) {
    throw new ApiError(
      403,
      'This account is not registered as a public authority. Authorities are registered by Oxy’s legal team: write to legal@oxy.so.',
      AUTHORITY_ORDER_ERROR_CODES.notRegistered,
    );
  }
  return entry;
}

function geoCountries(order: Pick<AuthorityOrderRow, 'action' | 'territorialScope'>): string[] {
  return order.action === 'remove' ? [GEO_RESTRICTION_WORLDWIDE] : [...order.territorialScope];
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

/**
 * Accept an order and apply it. Idempotent on the authority's own `orderReference`: sending the same
 * order again answers with the one that exists (and finishes enforcing it if it was interrupted).
 */
export async function submitAuthorityOrder(
  input: AuthorityOrderCreate,
  operator: AuthorityOperator,
  options: OrderOptions,
): Promise<AuthorityOrderView> {
  const now = options.now ?? new Date();
  const authority = authorityOf(operator, options.registry ?? (await loadIntakeRegistry()));
  if (!authority.orderKinds.includes(input.kind)) {
    throw new ApiError(
      403,
      'This authority may not send this kind of order.',
      AUTHORITY_ORDER_ERROR_CODES.kindNotAllowed,
    );
  }
  const db = getDb();
  const [existing] = await db
    .select()
    .from(authorityOrders)
    .where(
      and(
        eq(authorityOrders.authorityId, authority.id),
        eq(authorityOrders.orderReference, input.orderReference),
      ),
    )
    .limit(1);
  if (existing) {
    await enforceOrder(existing.id, now);
    return getOrderView(existing.id, operator, { registry: options.registry });
  }

  // Resolve what the order names, outside the transaction (it only reads).
  const resolved = await Promise.all(
    input.targets.map(async (url) => ({
      url,
      ...(await resolveContentUrl(url, { apiHosts: options.apiHosts })),
    })),
  );
  let subjectUserId: string | null = null;
  if (input.kind === 'information') {
    const [subject] = await db
      .select({ id: users.id })
      .from(users)
      .where(
        input.subject?.accountId
          ? eq(users.id, input.subject.accountId)
          : eq(users.username, (input.subject?.handle ?? '').replace(/^@/, '').toLowerCase()),
      )
      .limit(1);
    subjectUserId = subject?.id ?? null;
  }
  const actionable =
    input.kind === 'information'
      ? subjectUserId !== null
      : resolved.some((target) => target.resolution !== 'unresolved');
  const rejectedReason = actionable
    ? null
    : input.kind === 'information'
      ? 'No account matches the recipient the order names.'
      : 'None of the links the order names matches content on an Oxy service.';
  const scope =
    input.action === 'remove'
      ? [GEO_RESTRICTION_WORLDWIDE]
      : (input.territorialScope ?? [authority.memberState]);

  for (let attempt = 1; ; attempt += 1) {
    const id = uuidv7();
    const reference = newOrderReference();
    try {
      await db.transaction(async (tx) => {
        await tx.insert(authorityOrders).values({
          id,
          reference,
          kind: input.kind,
          authorityId: authority.id,
          authorityName: authority.name,
          memberState: authority.memberState,
          submittedByUserId: operator.userId,
          contactEmailCiphertext: sealSecret(operator.email ?? '', contactContext(id)),
          orderReference: input.orderReference,
          legalBasis: input.legalBasis,
          reasons: input.reasons,
          issuedAt: new Date(input.issuedAt),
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
          state: rejectedReason ? 'rejected' : 'applying',
          rejectedReason,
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
        });
        const contact = operator.email ?? '';
        await queueModerationMail(tx, {
          purpose: rejectedReason ? 'authority_order_rejected' : 'authority_order_acknowledgement',
          subject: rejectedReason
            ? `Order ${input.orderReference} could not be applied (${reference})`
            : `Receipt of order ${input.orderReference} (${reference})`,
          paragraphs: rejectedReason
            ? [
                'Hello,',
                `Oxy received your order ${input.orderReference} (our reference ${reference}) at ${now.toISOString()} and could not apply it: ${rejectedReason}`,
                'Send the order again with links that identify the content (a link to an Oxy file, or to a page of an Oxy application such as a Mention post).',
              ]
            : [
                'Hello,',
                `Oxy acknowledges receipt of your order ${input.orderReference} under ${input.kind === 'illegal_content' ? 'article 9' : 'article 10'} of the Digital Services Act at ${now.toISOString()}. Our reference is ${reference}.`,
                'The order is applied automatically, without review. You will be sent a confirmation of its effect.',
              ],
          subjectType: 'authority_order',
          subjectRefId: id,
          toAddress: contact,
        });
        await appendOrderEvent(
          tx,
          id,
          rejectedReason ? 'rejected' : 'acknowledged',
          null,
          rejectedReason ? { reason: rejectedReason } : undefined,
        );
      });
      logger.info('[AuthorityOrders] Order received', {
        orderId: id,
        kind: input.kind,
        authority: authority.id,
        rejected: rejectedReason !== null,
      });
      if (!rejectedReason) await enforceOrder(id, now);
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
    territorialScope: worldwide ? null : [...order.territorialScope],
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
  if (!order || order.state === 'rejected' || order.state === 'confirmed') return;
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
        : `- ${target.url}: ${order.action === 'remove' ? 'removed everywhere' : `restricted in ${order.territorialScope.join(', ')}`}`,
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

/** The order, if the operator's authority sent it; 404 otherwise, said exactly like no order. */
async function ownOrder(
  orderId: string,
  operator: AuthorityOperator,
  registry?: readonly AuthorityEntry[],
): Promise<AuthorityOrderRow> {
  const entry = authorityOf(operator, registry ?? (await loadIntakeRegistry()));
  const [order] = await getDb()
    .select()
    .from(authorityOrders)
    .where(and(eq(authorityOrders.id, orderId), eq(authorityOrders.authorityId, entry.id)))
    .limit(1);
  if (!order) throw new NotFoundError('Order not found');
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
    territorialScope: order.territorialScope,
    userNotice: order.userNotice,
    receivedAt: order.receivedAt.toISOString(),
    deadlineAt: order.deadlineAt?.toISOString() ?? null,
    appliedAt: order.appliedAt?.toISOString() ?? null,
    confirmedAt: order.confirmedAt?.toISOString() ?? null,
    withinDeadline:
      order.deadlineAt && order.confirmedAt ? order.confirmedAt <= order.deadlineAt : null,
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

/** The authority's own orders, newest first. */
export async function listOrderViews(
  operator: AuthorityOperator,
  options: { limit: number; registry?: readonly AuthorityEntry[] },
): Promise<AuthorityOrderView[]> {
  const entry = authorityOf(operator, options.registry ?? (await loadIntakeRegistry()));
  const rows = await getDb()
    .select({ id: authorityOrders.id })
    .from(authorityOrders)
    .where(eq(authorityOrders.authorityId, entry.id))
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
