import { and, eq, inArray, sql } from '@oxy.so/db/drizzle';
import type { Peable } from '@peable.to/sdk';
import { getDb, type Transaction } from '../config/postgres';
import {
  accessOfferSegments,
  mentionPlusWithdrawals,
  personalPlanCheckoutIntents,
} from '../db/schema';
import { type StandalonePlusProduct, standalonePlusProductOfOffer } from '@oxy.so/contracts';
import { plusSwitchUnavailable } from './mentionPlusCheckoutPolicy';
import {
  peableAmountSchema,
  peableReference,
  peableUnixSecondsSchema,
} from './peablePersonalBilling.service';
import {
  type PeablePersonalPaidContext,
  type PeablePaidInvoiceEvidence,
  assertOwnedPeableSubscription,
  readOwnedPeableSubscription,
  readPaidInvoice,
  readPeableInvoiceRefund,
  reconcilePeablePersonalSubscriptionState,
} from './peablePersonalEvidence.service';
import { readSubjectProductGrantSnapshot } from './productAccessPersistence.service';

type Intent = typeof personalPlanCheckoutIntents.$inferSelect;
type CreditNote = Awaited<ReturnType<Peable['creditNotes']['retrieve']>>;
type SwitchClient = Pick<
  Peable,
  'creditNotes' | 'invoices' | 'merchants' | 'paymentIntents' | 'refunds' | 'subscriptions'
>;
const SOURCE = 'oxy_one_switch_source';
const INTENT = 'oxy_one_switch_intent';

/** A switch and a statutory withdrawal can both settle the same paid Plus
 * invoice. Serialize the provider writes, including across worker processes. */
export function withMentionPlusSettlement<T>(
  sourceId: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${sourceId}, 0))`);
    return work(tx);
  });
}

/** The standalone Plus (any product's) a switch replaces, owned by the person switching. */
function assertStandalone(context: PeablePersonalPaidContext, accountId: string) {
  const product = standalonePlusProductOfOffer(context.offerId);
  if (context.accountId !== accountId || context.origin !== 'individual' || !product)
    throw new Error('Peable Plus switch ownership differs');
  return product;
}

async function currentPaidPeriod(
  client: SwitchClient,
  context: PeablePersonalPaidContext,
  subscription: Awaited<ReturnType<typeof readOwnedPeableSubscription>>,
  now: Date,
) {
  if (!subscription.latestInvoiceId) throw new Error('Peable Mention Plus has no current invoice');
  const invoice = await readPaidInvoice(client, context, subscription.latestInvoiceId, now);
  if (
    'status' in invoice ||
    invoice.periodStart !== subscription.currentPeriodStart ||
    invoice.periodEnd !== subscription.currentPeriodEnd
  )
    throw new Error('Peable Mention Plus current period is not verified paid');
  return invoice;
}

async function creditNotes(client: Pick<Peable, 'creditNotes'>, invoiceId: string) {
  const notes = await client.creditNotes.list({ invoice: invoiceId, limit: 100 });
  if (notes.has_more || notes.data.some((note) => peableReference(note.invoice) !== invoiceId))
    throw new Error('Peable Mention Plus credit notes are ambiguous');
  return notes.data;
}

function unusedCredit(
  invoice: PeablePaidInvoiceEvidence,
  notes: CreditNote[],
  refunded: bigint,
  at: number,
) {
  // Cash refunds already include the cash part of any credit note.
  const otherCredits = notes
    .filter((note) => note.status === 'issued')
    .reduce(
      (sum, note) =>
        sum +
        BigInt(peableAmountSchema.parse(note.total)) -
        BigInt(peableAmountSchema.parse(note.refund_amount)),
      BigInt(0),
    );
  const remaining = BigInt(invoice.amountPaid) - refunded - otherCredits;
  if (remaining < BigInt(0) || otherCredits < BigInt(0))
    throw new Error('Peable Mention Plus remaining paid value differs');
  const secondsLeft = Math.max(0, invoice.periodEnd - Math.max(invoice.periodStart, at));
  return (remaining * BigInt(secondsLeft)) / BigInt(invoice.periodEnd - invoice.periodStart);
}

function assertSwitchCredit(note: CreditNote, context: PeablePersonalPaidContext) {
  if (
    peableReference(note.customer) !== context.customerId ||
    note.livemode !== (context.mode === 'live') ||
    note.currency.toUpperCase() !== 'USD' ||
    note.type !== 'post_payment' ||
    note.credit_amount !== note.total ||
    note.credit_amount === '0' ||
    note.refund_amount !== '0' ||
    note.out_of_band_amount !== '0' ||
    !note.customer_balance_transaction
  )
    throw new Error('Peable Mention Plus balance credit differs');
}

export async function verifyPeableMentionPlusSwitch(
  client: SwitchClient,
  context: PeablePersonalPaidContext,
  sourceId: string,
  accountId: string,
  now: Date,
) {
  const product = assertStandalone(context, accountId);
  const old = await readOwnedPeableSubscription(client, context);
  if (old.status !== 'active' || old.currentPeriodEnd * 1000 <= now.getTime())
    throw plusSwitchUnavailable([product]);
  const invoice = await currentPaidPeriod(client, context, old, now);
  await assertNoPendingRefund(client, invoice.paymentIntentId);
  const { refunded } = await readPeableInvoiceRefund(client, context, invoice);
  const notes = await creditNotes(client, invoice.invoiceId);
  unusedCredit(invoice, notes, refunded, Math.floor(now.getTime() / 1000));
  const [withdrawal] = await getDb()
    .select({ sourceId: mentionPlusWithdrawals.sourceId })
    .from(mentionPlusWithdrawals)
    .where(eq(mentionPlusWithdrawals.sourceId, sourceId));
  if (withdrawal) throw plusSwitchUnavailable([product]);
}

async function assertNoPendingRefund(client: SwitchClient, paymentIntentId: string | null) {
  if (!paymentIntentId) throw new Error('Peable Mention Plus payment unavailable');
  const refunds = await client.refunds.list({ payment_intent: paymentIntentId, limit: 100 });
  if (refunds.has_more || refunds.data.some((refund) => refund.status === 'pending'))
    throw new Error('Peable Mention Plus refund is unresolved');
}

/** A withdrawal substitutes its statutory cash refund for any switch credit
 * on the same initial invoice. The provider also reverses the note's tax. */
export async function voidMentionPlusSwitchCredit(
  client: Pick<Peable, 'creditNotes'>,
  context: PeablePersonalPaidContext,
  sourceId: string,
  invoiceId: string,
  tx: Transaction,
) {
  const [switchIntent] = await tx
    .select({ id: personalPlanCheckoutIntents.id })
    .from(personalPlanCheckoutIntents)
    .where(
      and(
        eq(personalPlanCheckoutIntents.switchFromSourceId, sourceId),
        eq(personalPlanCheckoutIntents.state, 'fulfilled'),
      ),
    )
    .limit(1);
  if (!switchIntent) return;
  const notes = (await creditNotes(client, invoiceId)).filter(
    (note) => note.metadata[SOURCE] === sourceId && note.status === 'issued',
  );
  if (notes.length > 1) throw new Error('Peable Mention Plus switch credits are ambiguous');
  const [note] = notes;
  if (!note) return;
  assertSwitchCredit(note, context);
  const voided = await client.creditNotes.voidCreditNote(
    note.id,
    {},
    {
      idempotencyKey: `oxy-one-switch-withdrawal:${note.id}`,
    },
  );
  if (voided.id !== note.id || voided.status !== 'void')
    throw new Error('Peable Mention Plus balance credit reversal unconfirmed');
}

export async function settlePeableMentionPlusSwitch(
  client: SwitchClient,
  intent: Intent,
  one: PeablePersonalPaidContext,
  contextFor: (id: string) => Promise<PeablePersonalPaidContext>,
  clock: () => Date,
) {
  const { switchFromSourceId: sourceId, fulfilledSourceId, initialInvoiceId } = intent;
  if (!sourceId || !fulfilledSourceId || !initialInvoiceId || intent.switchCompletedAt) return;

  const old = await contextFor(sourceId);
  const product = assertStandalone(old, intent.subjectAccountId);
  if (old.customerId !== one.customerId || old.subscriptionId === one.subscriptionId)
    throw new Error('Peable Mention Plus switch customer differs');

  const completed = await withMentionPlusSettlement(sourceId, async (tx) => {
    const [current] = await tx
      .select()
      .from(personalPlanCheckoutIntents)
      .where(eq(personalPlanCheckoutIntents.id, intent.id));
    if (current?.switchCompletedAt) return false;

    const finish = async () => {
      await tx
        .update(personalPlanCheckoutIntents)
        .set({ switchCompletedAt: clock() })
        .where(eq(personalPlanCheckoutIntents.id, intent.id));
      return true;
    };
    const [withdrawal] = await tx
      .select()
      .from(mentionPlusWithdrawals)
      .where(eq(mentionPlusWithdrawals.sourceId, sourceId));
    if (withdrawal) return withdrawal.settledAt ? finish() : false;

    const marker = `oxy-one-switch:${intent.id}`;
    const fetchOld = async () => {
      // The cancellation comment survives a lost DELETE response.
      const raw = await client.subscriptions.retrieve(old.subscriptionId);
      return { raw, subscription: assertOwnedPeableSubscription(raw, old) };
    };
    let { raw, subscription } = await fetchOld();
    const alreadyCanceled = subscription.status === 'canceled';
    const canceledBySwitch = alreadyCanceled && raw.cancellation_details?.comment === marker;
    if (alreadyCanceled && !canceledBySwitch) {
      // Another cancellation owns this settlement. Scheduled cancellation only
      // reaches this branch once the Plus period has actually ended.
      return finish();
    }

    const initial = await readPaidInvoice(client, one, initialInvoiceId, clock());
    if ('status' in initial) throw new Error('Peable Oxy One switch invoice is unpaid');
    if (!canceledBySwitch) {
      const currentOne = await readOwnedPeableSubscription(client, one);
      const { refunded } = await readPeableInvoiceRefund(client, one, initial);
      if (refunded > BigInt(0) || currentOne.status === 'canceled') return finish();
      const { grants } = await readSubjectProductGrantSnapshot(
        one.accountId,
        product.productId,
        clock(),
        tx,
      );
      const plusSegmentIds = grants
        .filter(
          ({ benefit }) => benefit.kind === 'capability' && benefit.key === product.capabilityKey,
        )
        .map(({ sourceSegmentId }) => sourceSegmentId);
      const [plus] = await tx
        .select({ id: accessOfferSegments.id })
        .from(accessOfferSegments)
        .where(
          and(
            eq(accessOfferSegments.subscriptionId, fulfilledSourceId),
            inArray(accessOfferSegments.id, plusSegmentIds),
          ),
        )
        .limit(1);
      if (currentOne.status !== 'active' || !plus)
        throw new Error(`Peable Oxy One has no active ${product.displayName} grant`);

      const invoice = await currentPaidPeriod(client, old, subscription, clock());
      await assertNoPendingRefund(client, invoice.paymentIntentId);
      await client.subscriptions.cancel(old.subscriptionId, {
        invoice_now: false,
        prorate: false,
        cancellation_details: { comment: marker },
      });
      ({ raw, subscription } = await fetchOld());
      if (subscription.status !== 'canceled' || raw.cancellation_details?.comment !== marker)
        throw new Error('Peable Mention Plus switch cancellation unconfirmed');
    }

    // Use the time One was paid, or the end of Plus if earlier. Delayed webhook
    // processing does not cost the payer any of the overlap.
    const switchAt = Math.min(initial.paidAt, peableUnixSecondsSchema.parse(raw.ended_at));
    const invoice = await currentPaidPeriod(client, old, subscription, clock());
    const overlapping = [invoice];
    if (switchAt < invoice.periodStart) {
      // The old subscription renewed while the switch was being recovered.
      // Credit the unused tail of the preceding paid invoice as well.
      const invoices = await client.invoices.list({ subscription: old.subscriptionId, limit: 100 });
      if (invoices.has_more)
        throw new Error('Peable Mention Plus overlapping invoices are ambiguous');
      for (const previous of invoices.data) {
        if (
          previous.id === invoice.invoiceId ||
          previous.status !== 'paid' ||
          previous.period_end <= switchAt ||
          (previous.billing_reason !== 'subscription_create' &&
            previous.billing_reason !== 'subscription_cycle')
        )
          continue;
        const paid = await readPaidInvoice(client, old, previous.id, clock());
        if ('status' in paid || paid.periodEnd > invoice.periodStart)
          throw new Error('Peable Mention Plus overlapping invoice differs');
        overlapping.push(paid);
      }
    }
    for (const paid of overlapping)
      await creditUnusedPlusTime(client, old, product, paid, intent.id, sourceId, switchAt);
    return finish();
  });
  if (completed) await reconcilePeablePersonalSubscriptionState(client, old, sourceId, clock);
}

async function creditUnusedPlusTime(
  client: SwitchClient,
  context: PeablePersonalPaidContext,
  product: StandalonePlusProduct,
  invoice: PeablePaidInvoiceEvidence,
  intentId: string,
  sourceId: string,
  switchAt: number,
) {
  const notes = await creditNotes(client, invoice.invoiceId);
  const previous = notes.filter((note) => note.metadata[INTENT] === intentId);
  if (previous.length > 1) throw new Error('Peable Mention Plus switch credit is ambiguous');
  if (previous[0]) {
    assertSwitchCredit(previous[0], context);
    if (previous[0].status !== 'issued' || previous[0].metadata[SOURCE] !== sourceId)
      throw new Error('Peable Mention Plus switch credit differs');
    return;
  }
  await assertNoPendingRefund(client, invoice.paymentIntentId);
  const { refunded } = await readPeableInvoiceRefund(client, context, invoice);
  const credit = unusedCredit(invoice, notes, refunded, switchAt);
  if (credit === BigInt(0)) return;

  const note = await client.creditNotes.create(
    {
      invoice: invoice.invoiceId,
      amount: String(credit),
      credit_amount: String(credit),
      memo: `Unused ${product.displayName} time after switching to Oxy One`,
      metadata: { [INTENT]: intentId, [SOURCE]: sourceId },
    },
    { idempotencyKey: `oxy-one-switch:${intentId}:${invoice.invoiceId}` },
  );
  assertSwitchCredit(note, context);
  if (
    peableReference(note.invoice) !== invoice.invoiceId ||
    note.status !== 'issued' ||
    note.credit_amount !== String(credit) ||
    note.metadata[INTENT] !== intentId ||
    note.metadata[SOURCE] !== sourceId
  )
    throw new Error('Peable Mention Plus switch credit unconfirmed');
}
