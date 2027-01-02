/**
 * The parts every one-time order on Oxy's own Peable merchant shares: an Oxy
 * intent is persisted first, then one hosted Checkout Session bound to it, and
 * only a provider readback of that session says it was paid.
 */
import { type Peable, PeableError } from '@peable.to/sdk';
import { eq } from '@oxy.so/db/drizzle';
import type { Transaction } from '../config/postgres';
import { accountClosureFences } from '../db/schema/accountClosureFences';
import { users } from '../db/schema/users';
import { ApiError } from '../utils/error';
import { peableReference } from './peablePersonalBilling.service';

export const SESSION_WINDOW_SECONDS = 23 * 60 * 60;
// Peable requires a new session to have at least 30 minutes remaining.
export const MINIMUM_CREATE_WINDOW_SECONDS = 35 * 60;

export type CheckoutSession = Awaited<ReturnType<Peable['checkout']['sessions']['retrieve']>>;

/** What the frozen intent says its session must be. */
export interface OneTimeSessionBinding {
  /** The intent's `client_reference_id`. */
  readonly reference: string;
  readonly mode: string;
  readonly customerId: string | null;
  readonly currency: string;
  readonly amountMinorUnits: number;
  readonly providerExpiresAt: Date;
  readonly providerSessionId: string | null;
}

export function assertOneTimeSession(
  expected: OneTimeSessionBinding,
  session: CheckoutSession,
  label: string,
  expectedSessionId?: string,
): void {
  if (
    !/^cs_[A-Za-z0-9_]+$/.test(session.id) ||
    (expectedSessionId && session.id !== expectedSessionId) ||
    (expected.providerSessionId && session.id !== expected.providerSessionId) ||
    session.client_reference_id !== expected.reference ||
    session.mode !== 'payment' ||
    session.ui_mode !== 'hosted' ||
    session.livemode !== (expected.mode === 'live') ||
    !expected.customerId ||
    peableReference(session.customer) !== expected.customerId ||
    session.connected_account !== null ||
    session.currency !== expected.currency ||
    session.amount_subtotal !== String(expected.amountMinorUnits) ||
    session.amount_total !== String(expected.amountMinorUnits) ||
    session.expires_at * 1000 !== expected.providerExpiresAt.getTime() ||
    session.automatic_tax.enabled !== true
  )
    throw new Error(`Peable ${label} session binding differs`);
}

export function hostedCheckoutUrl(session: CheckoutSession, label: string): string {
  const url = new URL(session.url ?? '');
  if (
    url.origin !== 'https://checkout.peable.to' ||
    url.username ||
    url.password ||
    url.pathname !== `/c/${session.id}` ||
    !new URLSearchParams(url.hash.slice(1)).get('cs')?.startsWith(`${session.id}_secret_`)
  )
    throw new Error(`Peable ${label} checkout URL differs`);
  return url.href;
}

/** The intent and customer are persisted before the create. Find a session
 * whose response was lost, even after Peable's idempotency cache expires. */
export async function findSessionByReference(
  client: Peable,
  input: { customerId: string; createdAt: Date; reference: string; label: string },
): Promise<CheckoutSession | undefined> {
  const sessions = client.checkout.sessions.list({
    customer: input.customerId,
    created: { gte: Math.floor(input.createdAt.getTime() / 1000) - 60 },
    limit: 100,
  });
  let match: CheckoutSession | undefined;
  for await (const session of sessions) {
    if (session.client_reference_id !== input.reference) continue;
    if (match) throw new Error(`Peable ${input.label} sessions are ambiguous`);
    match = session;
  }
  return match;
}

/** Call off an open session, and with it the payment the payer started but did
 * not finish. Peable answers `checkout_session_not_open` when the session
 * already ended or its payment is already moving: the caller re-reads it. Any
 * other failure is thrown, because it proves nothing about the payment. */
export async function expireOpenSession(client: Peable, sessionId: string): Promise<void> {
  try {
    await client.checkout.sessions.expire(sessionId);
  } catch (error) {
    if (!(error instanceof PeableError && error.code === 'checkout_session_not_open')) throw error;
  }
}

/** `paid` only for a complete, taxed, paid order with its payment. */
export async function readSessionSettlement(
  client: Peable,
  session: CheckoutSession,
  label: string,
): Promise<'pending' | 'paid' | 'closed'> {
  if (session.status === 'complete' && session.payment_status === 'paid') {
    if (session.automatic_tax.status !== 'complete' || !peableReference(session.payment_intent))
      throw new Error(`Peable ${label} settlement is incomplete`);
    return 'paid';
  }
  if (session.status === 'expired') return 'closed';
  if (session.status === 'complete' && session.payment_status === 'unpaid') {
    const paymentId = peableReference(session.payment_intent);
    if (paymentId) {
      const payment = await client.paymentIntents.retrieve(paymentId);
      if (payment.id !== paymentId) throw new Error(`Peable ${label} payment binding differs`);
      if (payment.status === 'canceled') return 'closed';
    }
  }
  return 'pending';
}

/** The account-closure fence takes the same row lock before checking holds. */
export async function lockPersonalBillingAccount(tx: Transaction, accountId: string) {
  const [account] = await tx
    .select({ kind: users.kind, status: users.accountStatus, email: users.email, type: users.type })
    .from(users)
    .where(eq(users.id, accountId))
    .for('update');
  const [fence] = await tx
    .select()
    .from(accountClosureFences)
    .where(eq(accountClosureFences.accountId, accountId));
  if (
    account?.kind !== 'personal' ||
    account.status !== 'active' ||
    account.type !== 'local' ||
    fence
  )
    throw new ApiError(403, 'Personal account is unavailable', 'ACCOUNT_UNAVAILABLE');
  return account;
}
