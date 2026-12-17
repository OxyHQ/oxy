/**
 * Verifying who sent an authority order, and resuming it (docs/moderation/legal-flows-design.md §2.4–2.5).
 *
 * An order that is not applicable waits in one of two states, and leaves it by itself:
 *
 *  - `pending_verification` — its sender is not verified (an authority Oxy does not know, or no
 *    callback through the published contact yet). Leaves when the authority is registered
 *    ({@link registerAuthority}) and the callback is recorded ({@link recordCallback}), or ends in
 *    {@link rejectOrder}.
 *  - `needs_information` — it lacks an element art. 9(2) / 10(2) requires. Leaves when the sender
 *    supplies it ({@link supplementOrder}).
 *
 * Both end the same way: {@link reevaluateOrder} recomputes everything from what is stored, and an
 * order that is now complete AND verified becomes `applying` and takes the existing apply path
 * (`enforceOrder`). No staff review any order; the only manual act is the callback itself, recorded by
 * a first-party service through the authenticated internal routes.
 */

import { and, eq, inArray, isNull } from '@oxy.so/db/drizzle';
import {
  AUTHORITY_ORDER_ERROR_CODES,
  type AuthorityOrderSupplement,
  type AuthorityOrderView,
  type AuthorityRegister,
} from '@oxy.so/contracts';
import { findAuthorityForEmail } from '../../config/authorityRegistry';
import { getDb, type Transaction } from '../../config/postgres';
import {
  authorities,
  authorityOrderTargets,
  authorityOrders,
  type AuthorityOrderRow,
  type AuthorityRow,
} from '../../db/schema';
import { ApiError } from '../../utils/error';
import { logger } from '../../utils/logger';
import { openSecret } from '../../utils/secretBox';
import { authorityEntryOf, loadAuthorityRegistry } from './authorityRegistry.service';
import { missingOrderElements } from './authorityOrderElements';
import {
  type AuthorityOperator,
  appendOrderEvent,
  contactContext,
  enforceOrder,
  getOrderView,
  ownOrder,
  queueNeedsInformationMail,
  resolveOrderSubject,
  resolveOrderTargets,
} from './authorityOrders.service';
import { evaluateVerification } from './authorityVerification';
import { queueModerationMail } from './moderationMail.service';

const WAITING = ['pending_verification', 'needs_information'] as const;

/** What re-evaluating an order decided. */
export interface Reevaluation {
  orderId: string;
  from: string;
  to: string;
  applying: boolean;
}

/**
 * Recompute an order's verification and completeness from what is stored, and move it on: complete and
 * verified → `applying` (then carried out); otherwise it stays or becomes `needs_information` /
 * `pending_verification`. Idempotent. Only a waiting order is touched.
 */
export async function reevaluateOrder(
  orderId: string,
  options: { now?: Date; actor?: string | null } = {},
): Promise<Reevaluation | null> {
  const now = options.now ?? new Date();
  const registry = await loadAuthorityRegistry();
  const result = await getDb().transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(authorityOrders)
      .where(eq(authorityOrders.id, orderId))
      .for('update');
    if (!order || !WAITING.includes(order.state as (typeof WAITING)[number])) return null;

    // The authority the sender's mailbox belongs to, now (it may have been registered since).
    const authority = findAuthorityForEmail(`sender@${order.senderEmailDomain}`, registry);
    const kindAllowed = !authority || authority.orderKinds.includes(order.kind);
    const targets = await tx
      .select({ resolution: authorityOrderTargets.resolution })
      .from(authorityOrderTargets)
      .where(eq(authorityOrderTargets.orderId, order.id));
    const missing = missingOrderElements({
      kind: order.kind,
      legalBasis: order.legalBasis,
      reasons: order.reasons,
      territorialScope: order.territorialScope,
      redress: order.redressInformation,
      targetsNamed: targets.length,
      targetsLocatable: targets.filter((target) => target.resolution !== 'unresolved').length,
      recipientNamed: order.informationSubjectUserId !== null,
      recipientFound: order.informationSubjectUserId !== null,
      informationRequested: order.informationRequested,
    });
    const verification = evaluateVerification({
      senderEmail: `sender@${order.senderEmailDomain}`,
      authority,
      eidasSignatureValid: order.eidasSignatureValid,
      callbackConfirmedAt: order.callbackConfirmedAt ?? authority?.callbackConfirmedAt ?? null,
    });

    if (!kindAllowed) {
      // A registered authority that may not send this kind of order: ended, not applied.
      await tx
        .update(authorityOrders)
        .set({
          state: 'rejected',
          rejectedReason: 'This authority is not registered to send this kind of order.',
          verificationStatus: 'rejected',
          authorityId: authority?.id ?? null,
          updatedAt: now,
        })
        .where(eq(authorityOrders.id, order.id));
      await appendOrderEvent(tx, order.id, 'rejected', null, { reason: 'kind_not_allowed' });
      await queueSenderMail(tx, order, 'authority_order_rejected', 'could not be applied', [
        `Your order ${order.orderReference} (our reference ${order.reference}) could not be applied: your authority is not registered to send this kind of order.`,
      ]);
      return { order, to: 'rejected', applying: false, changed: true };
    }

    const to: 'applying' | 'pending_verification' | 'needs_information' =
      missing.length > 0
        ? 'needs_information'
        : verification.verified
          ? 'applying'
          : 'pending_verification';
    const callbackFromAuthority =
      order.callbackConfirmedAt === null && verification.verified && authority?.callbackConfirmedAt
        ? {
            callbackConfirmedAt: authority.callbackConfirmedAt,
            callbackConfirmedBy: 'registry:authority-callback',
            callbackContactUrl: authority.contactUrl ?? '',
            callbackContactSource: 'registry' as const,
          }
        : {};
    await tx
      .update(authorityOrders)
      .set({
        state: to,
        authorityId: authority?.id ?? order.authorityId,
        ...(authority ? { authorityName: authority.name, memberState: authority.memberState } : {}),
        missingElements: missing,
        verificationStatus: verification.status,
        senderDomainOfficial: verification.senderDomainOfficial,
        senderDomainMatchesAuthority: verification.senderDomainMatchesAuthority,
        ...callbackFromAuthority,
        updatedAt: now,
      })
      .where(eq(authorityOrders.id, order.id));

    const changedStatus = verification.status !== order.verificationStatus;
    if (changedStatus) {
      await appendOrderEvent(tx, order.id, 'verification_updated', null, {
        from: order.verificationStatus,
        to: verification.status,
        authority: authority?.id ?? null,
      });
    }
    if (to === 'needs_information' && missing.join() !== order.missingElements.join()) {
      await queueNeedsInformationMail(tx, order.id, order, missing);
      await appendOrderEvent(tx, order.id, 'needs_information', null, { missing });
    }
    if (to === 'applying') {
      await queueSenderMail(tx, order, 'authority_order_acknowledgement', 'is now being applied', [
        `Your order ${order.orderReference} (our reference ${order.reference}) is complete and its sender is verified: it is being applied now. You will be sent a confirmation of its effect.`,
      ]);
    }
    return { order, to, applying: to === 'applying', changed: to !== order.state || changedStatus };
  });
  if (!result) return null;
  if (result.applying) await enforceOrder(orderId, now);
  logger.info('[AuthorityOrders] Order re-evaluated', {
    orderId,
    from: result.order.state,
    to: result.to,
  });
  return { orderId, from: result.order.state, to: result.to, applying: result.applying };
}

/** A mail to the sender of an order, at its sealed contact. */
async function queueSenderMail(
  tx: Transaction,
  order: AuthorityOrderRow,
  purpose: 'authority_order_acknowledgement' | 'authority_order_rejected',
  what: string,
  paragraphs: string[],
): Promise<void> {
  await queueModerationMail(tx, {
    purpose,
    subject: `Order ${order.orderReference} ${what} (${order.reference})`,
    paragraphs: ['Hello,', ...paragraphs],
    subjectType: 'authority_order',
    subjectRefId: order.id,
    toAddress: openSecret(order.contactEmailCiphertext, contactContext(order.id)),
  });
}

async function waitingOrders(where: ReturnType<typeof and> | undefined): Promise<string[]> {
  const rows = await getDb()
    .select({ id: authorityOrders.id })
    .from(authorityOrders)
    .where(and(inArray(authorityOrders.state, [...WAITING]), where));
  return rows.map((row) => row.id);
}

/**
 * A lowercase hyphen slug of at most 40 characters. Linear on purpose: the name is user-supplied, and the
 * obvious `.replace(/^-+|-+$/g, '')` backtracks on a long run of hyphens.
 */
function slugOf(name: string): string {
  const parts: string[] = [];
  let current = '';
  for (const char of name.toLowerCase()) {
    if ((char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')) {
      current += char;
    } else if (current) {
      parts.push(current);
      current = '';
    }
  }
  if (current) parts.push(current);
  return parts.join('-').slice(0, 40).replace(/-$/, '');
}

/**
 * Register an authority Oxy did not know, once it has been verified: the row, and then every waiting order
 * from a mailbox on its allowed domains is re-evaluated. Registering applies nothing by itself — the
 * callback is still required.
 */
export async function registerAuthority(
  input: AuthorityRegister,
  options: { now?: Date } = {},
): Promise<{ authorityId: string; reevaluated: number }> {
  const now = options.now ?? new Date();
  const id = input.id ?? `auth-${input.country.toLowerCase()}-${slugOf(input.englishName)}`;
  const inserted = await getDb()
    .insert(authorities)
    .values({
      id,
      country: input.country,
      name: input.name,
      englishName: input.englishName,
      contactUrl: input.contactUrl,
      websiteDomain: new URL(input.contactUrl).hostname.replace(/^www\./, ''),
      allowedEmailDomains: input.allowedEmailDomains.map((domain) => domain.toLowerCase()),
      kind: input.kind,
      orderKinds: input.orderKinds,
      status: 'registered',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted.length === 0) {
    throw new ApiError(
      409,
      'An authority with this id is already registered.',
      AUTHORITY_ORDER_ERROR_CODES.authorityExists,
    );
  }
  const entry = authorityEntryOf(inserted[0] as AuthorityRow);
  let reevaluated = 0;
  for (const orderId of await waitingOrders(isNull(authorityOrders.authorityId))) {
    const [order] = await getDb()
      .select({ domain: authorityOrders.senderEmailDomain })
      .from(authorityOrders)
      .where(eq(authorityOrders.id, orderId));
    if (!order || !findAuthorityForEmail(`sender@${order.domain}`, [entry])) continue;
    await getDb().transaction((tx) =>
      appendOrderEvent(tx, orderId, 'authority_registered', null, { authorityId: id }),
    );
    await reevaluateOrder(orderId, { now });
    reevaluated += 1;
  }
  logger.info('[AuthorityOrders] Authority registered', { authorityId: id, reevaluated });
  return { authorityId: id, reevaluated };
}

/**
 * Record that a callback through the authority's PUBLISHED contact confirmed an order. The contact is
 * the registry's (`authorities.contact_url`): it is copied from there, the source can only be `registry`,
 * and an order whose authority is not registered cannot have a callback recorded at all. The callback
 * also stands for the authority's later orders (`authorities.callback_confirmed_at`).
 */
export async function recordCallback(
  orderId: string,
  input: { note?: string },
  actor: string,
  options: { now?: Date } = {},
): Promise<{ reevaluated: number }> {
  const now = options.now ?? new Date();
  const db = getDb();
  const [order] = await db
    .select()
    .from(authorityOrders)
    .where(eq(authorityOrders.id, orderId))
    .limit(1);
  if (!order) throw new ApiError(404, 'Order not found', 'NOT_FOUND');
  if (!WAITING.includes(order.state as (typeof WAITING)[number])) {
    throw new ApiError(
      409,
      'This order is not waiting for a verification.',
      AUTHORITY_ORDER_ERROR_CODES.notPending,
    );
  }
  // The authority may have been registered after the order arrived: link it first.
  await reevaluateOrder(orderId, { now });
  const [fresh] = await db
    .select()
    .from(authorityOrders)
    .where(eq(authorityOrders.id, orderId))
    .limit(1);
  if (fresh && !WAITING.includes(fresh.state as (typeof WAITING)[number])) {
    throw new ApiError(
      409,
      'This order is no longer waiting for a verification.',
      AUTHORITY_ORDER_ERROR_CODES.notPending,
    );
  }
  if (!fresh?.authorityId) {
    throw new ApiError(
      409,
      'The authority is not registered: register it first, so the callback goes through its published contact.',
      AUTHORITY_ORDER_ERROR_CODES.authorityNotRegistered,
    );
  }
  const authorityId = fresh.authorityId;
  await db.transaction(async (tx) => {
    const [authority] = await tx
      .select()
      .from(authorities)
      .where(eq(authorities.id, authorityId))
      .for('update');
    if (!authority) return;
    await tx
      .update(authorities)
      .set({ callbackConfirmedAt: authority.callbackConfirmedAt ?? now, updatedAt: now })
      .where(eq(authorities.id, authorityId));
    await tx
      .update(authorityOrders)
      .set({
        callbackConfirmedAt: now,
        callbackConfirmedBy: actor,
        callbackContactUrl: authority.contactUrl,
        callbackContactSource: 'registry',
        callbackNote: input.note ?? null,
        updatedAt: now,
      })
      .where(and(eq(authorityOrders.id, orderId), isNull(authorityOrders.callbackConfirmedAt)));
    await appendOrderEvent(tx, orderId, 'callback_confirmed', null, {
      by: actor,
      contactSource: 'registry',
      contactUrl: authority.contactUrl,
    });
  });
  let reevaluated = 0;
  for (const id of await waitingOrders(eq(authorityOrders.authorityId, authorityId))) {
    await reevaluateOrder(id, { now });
    reevaluated += 1;
  }
  return { reevaluated };
}

/** The sender is not the authority it says: the order ends, nothing was ever applied. */
export async function rejectOrder(
  orderId: string,
  input: { reason: string },
  actor: string,
  options: { now?: Date } = {},
): Promise<void> {
  const now = options.now ?? new Date();
  await getDb().transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(authorityOrders)
      .where(eq(authorityOrders.id, orderId))
      .for('update');
    if (!order) throw new ApiError(404, 'Order not found', 'NOT_FOUND');
    if (!WAITING.includes(order.state as (typeof WAITING)[number])) {
      throw new ApiError(
        409,
        'This order is not waiting for a verification.',
        AUTHORITY_ORDER_ERROR_CODES.notPending,
      );
    }
    await tx
      .update(authorityOrders)
      .set({
        state: 'rejected',
        rejectedReason: input.reason,
        verificationStatus: 'rejected',
        updatedAt: now,
      })
      .where(eq(authorityOrders.id, orderId));
    await appendOrderEvent(tx, orderId, 'rejected', null, { by: actor, reason: input.reason });
    await queueSenderMail(tx, order, 'authority_order_rejected', 'could not be applied', [
      `Your order ${order.orderReference} (our reference ${order.reference}) could not be applied: Oxy could not verify that it comes from the authority it names. Nothing was done and nobody was told.`,
    ]);
  });
}

/**
 * The sender completes an order that was held for missing elements. Only a `needs_information` order
 * takes it; what arrives is stored, the order is checked again, and if it is now complete and its sender
 * verified it is applied.
 */
export async function supplementOrder(
  orderId: string,
  operator: AuthorityOperator,
  input: AuthorityOrderSupplement,
  options: { apiHosts: readonly string[]; registry?: Parameters<typeof ownOrder>[2]; now?: Date },
): Promise<AuthorityOrderView> {
  const now = options.now ?? new Date();
  const order = await ownOrder(orderId, operator, options.registry);
  if (order.state !== 'needs_information') {
    throw new ApiError(
      409,
      'This order is not waiting for information.',
      AUTHORITY_ORDER_ERROR_CODES.notAwaitingInformation,
    );
  }
  const newTargets = input.targets
    ? await resolveOrderTargets(input.targets, options.apiHosts)
    : [];
  const subjectUserId =
    input.subject !== undefined ? await resolveOrderSubject(input.subject) : null;
  await getDb().transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(authorityOrders)
      .where(eq(authorityOrders.id, orderId))
      .for('update');
    if (locked?.state !== 'needs_information') {
      throw new ApiError(
        409,
        'This order is not waiting for information.',
        AUTHORITY_ORDER_ERROR_CODES.notAwaitingInformation,
      );
    }
    const known = new Set(
      (
        await tx
          .select({ url: authorityOrderTargets.url })
          .from(authorityOrderTargets)
          .where(eq(authorityOrderTargets.orderId, orderId))
      ).map((row) => row.url),
    );
    const fresh = newTargets.filter((target) => !known.has(target.url));
    if (fresh.length > 0) {
      await tx.insert(authorityOrderTargets).values(
        fresh.map((target) => ({
          orderId,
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
    await tx
      .update(authorityOrders)
      .set({
        ...(input.legalBasis !== undefined ? { legalBasis: input.legalBasis } : {}),
        ...(input.reasons !== undefined ? { reasons: input.reasons } : {}),
        ...(input.redress !== undefined ? { redressInformation: input.redress } : {}),
        ...(input.territorialScope !== undefined && locked.action !== 'remove'
          ? { territorialScope: input.territorialScope }
          : {}),
        ...(input.informationRequested !== undefined
          ? { informationRequested: input.informationRequested }
          : {}),
        ...(input.subject !== undefined ? { informationSubjectUserId: subjectUserId } : {}),
        ...(input.issuingAuthority !== undefined && locked.authorityId === null
          ? {
              authorityName: input.issuingAuthority.name,
              memberState: input.issuingAuthority.country,
            }
          : {}),
        updatedAt: now,
      })
      .where(eq(authorityOrders.id, orderId));
    await appendOrderEvent(tx, orderId, 'information_supplemented', operator.userId, {
      elements: Object.entries(input)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key),
    });
  });
  await reevaluateOrder(orderId, { now });
  return getOrderView(orderId, operator, { registry: options.registry });
}

/** The sweep's net: waiting orders re-checked, so an authority registered or a callback recorded is never missed. */
export async function reevaluateWaitingOrders(now: Date, limit = 50): Promise<number> {
  const ids = (
    await getDb()
      .select({ id: authorityOrders.id })
      .from(authorityOrders)
      .where(inArray(authorityOrders.state, [...WAITING]))
      .orderBy(authorityOrders.updatedAt)
      .limit(limit)
  ).map((row) => row.id);
  let moved = 0;
  for (const id of ids) {
    const outcome = await reevaluateOrder(id, { now });
    if (outcome && outcome.to !== outcome.from) moved += 1;
  }
  return moved;
}
