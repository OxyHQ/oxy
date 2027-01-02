import { integerCheck, urlCheck } from '@oxy.so/contracts';
import { readFile } from 'node:fs/promises';
import { and, asc, eq, gt, inArray, isNotNull, isNull, or } from '@oxy.so/db/drizzle';
import type { Peable, PeableOxyHost, WebhookEvent } from '@peable.to/sdk';
import { z } from 'zod';
import { assertBillingDatabaseNamespace } from '../config/billingNamespace';
import { getDb } from '../config/postgres';
import {
  accessOfferSegments,
  accessSubscriptionSources,
  personalPlanCheckoutIntents,
} from '../db/schema';
import { logger } from '../utils/logger';
import { broadcastProductAccessChanged } from '../utils/socket';
import {
  assertPeableBillingWorkloadConfiguration,
  assertPeableBillingMerchant,
  createPeableBillingClient,
} from './peableBillingWorkload.service';
import { PEABLE_CUSTOMER_ACCOUNT_KEY } from './peableBillingCustomer.service';
import { createPeablePersonalCheckoutProvider } from './peablePersonalCheckout.service';
import {
  peablePersonalManagementConfigurationSchema,
  stopPeablePersonalManagement,
} from './peablePersonalManagement.service';
import {
  assertPeablePersonalReconciliationComplete,
  reconcilePeablePersonalInvoiceState,
  reconcilePeablePersonalSubscriptionState,
  type PeablePersonalPaidContext,
} from './peablePersonalEvidence.service';
import {
  peableInstantToIso,
  peableReference,
  readNativeSubscription,
} from './peablePersonalBilling.service';
import {
  closePersonalPlanCheckoutFromProvider,
  personalCheckoutSnapshotFromIntent,
  resumePersonalPlanCheckout,
  type PersonalCheckoutProvider,
} from './personalPlanCheckout.service';
import { loadProductBillingCatalogue } from './productBillingCatalogue.service';
import { createCreditPackCheckout } from './creditPackCheckout.service';
import { expireOpenSession, findSessionByReference } from './peableOneTimeOrder.service';
import { processMentionPlusWithdrawals } from './mentionPlusWithdrawal.service';
import { mentionPlusSwitchUnavailable } from './mentionPlusCheckoutPolicy';
import {
  settlePeableMentionPlusSwitch,
  verifyPeableMentionPlusSwitch,
} from './peableMentionPlusSwitch.service';

export const peablePersonalRuntimeConfigurationSchema = peablePersonalManagementConfigurationSchema
  .extend({
    purchasesEnabled: z.boolean(),
    oxyOnePurchasesEnabled: z.boolean().default(false),
    checkout: z
      .object({
        returnUrl: z
          .string()
          .check(urlCheck())
          .refine((value) => new URL(value).protocol === 'https:'),
      })
      .strict()
      .optional(),
    eventsEnabled: z.boolean(),
    recoveryEnabled: z.boolean(),
    recoveryIntervalMilliseconds: z.number().check(integerCheck()).min(60_000).max(86_400_000),
  })
  .strict()
  .refine(
    (value) => !(value.purchasesEnabled || value.oxyOnePurchasesEnabled) || !!value.checkout,
    'Purchases require a checkout return URL',
  );
type RuntimeConfiguration = z.input<typeof peablePersonalRuntimeConfigurationSchema>;

/** The Peable events this runtime acts on. Each only says WHICH object to
 * re-read; nothing in a delivery body is ever applied. */
export const PEABLE_PERSONAL_EVENT_TYPES = [
  'checkout.session.completed',
  'checkout.session.expired',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.voided',
  'invoice.marked_uncollectible',
  'charge.refunded',
  'refund.created',
  'refund.updated',
  'refund.failed',
] as const;

const ignored = { status: 'ignored' as const };

/** A payment that failed or was called off: nothing is moving and nothing will. */
const DEAD_PAYMENT_STATUSES: ReadonlySet<string> = new Set(['requires_payment_method', 'canceled']);

/** Reconciliation outcomes that recorded something about what an account owns. */
const ACCESS_RECORDED = new Set(['recorded', 'revoked', 'fenced', 'updated', 'review_required']);

/**
 * Tell the account's connected clients, after the write has committed, that
 * what it owns (or its checkout) may have changed, so they read it once
 * instead of polling. Best effort: a failed signal never fails a delivery.
 */
function announceAccessChange(accountId: string): void {
  try {
    broadcastProductAccessChanged([accountId]);
  } catch (error) {
    logger.warn('Product access signal failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Pass a reconciliation result through, signalling when it recorded a change. */
function announcedWhenRecorded<T extends { status: string }>(accountId: string, result: T): T {
  if (ACCESS_RECORDED.has(result.status)) announceAccessChange(accountId);
  return result;
}

export function createPeablePersonalRuntime(
  client: Peable,
  rawConfiguration: RuntimeConfiguration,
  webhookSecret?: string,
  dependencies: {
    checkoutProvider?: PersonalCheckoutProvider;
    clock?: () => Date;
    loadCatalogue?: typeof loadProductBillingCatalogue;
  } = {},
) {
  const configuration = peablePersonalRuntimeConfigurationSchema.parse(rawConfiguration);
  if (configuration.eventsEnabled && !webhookSecret)
    throw new Error('Peable event verification unconfigured');
  for (const offer of configuration.offers)
    if (
      (offer.kind !== undefined || offer.interval === 'year') &&
      offer.amountMinorUnits === undefined
    )
      throw new Error('Reviewed product price required');
  const clock = dependencies.clock ?? (() => new Date());
  const namespace = configuration.namespace;
  const creditPacks = createCreditPackCheckout(
    client,
    configuration,
    clock,
    dependencies.loadCatalogue,
  );
  const providerFor = (kind: 'existing_product' | 'oxy_one', enabled: boolean) => {
    const offers = configuration.offers.filter((offer) => (offer.kind ?? 'oxy_one') === kind);
    if (!enabled || !configuration.checkout || !offers.length) return undefined;
    return createPeablePersonalCheckoutProvider(
      client,
      {
        merchantId: configuration.merchantId,
        applicationId: configuration.applicationId,
        namespace,
        returnUrl: configuration.checkout.returnUrl,
        offers: offers.map((offer) => ({
          offerId: offer.offerId,
          offerVersion: offer.offerVersion,
          priceId: offer.providerPriceId,
          amountMinorUnits: offer.amountMinorUnits ?? 2999,
          currency: 'USD' as const,
          interval: offer.interval ?? 'month',
          trial: 'none' as const,
        })),
      },
      clock,
      {
        purchasesEnabled: true,
        async verifyMentionPlusSwitch(sourceId, accountId) {
          if (!configuration.recoveryEnabled || !configuration.eventsEnabled)
            throw mentionPlusSwitchUnavailable();
          try {
            await verifyPeableMentionPlusSwitch(
              client,
              await loadContext(sourceId),
              sourceId,
              accountId,
              clock(),
            );
          } catch {
            throw mentionPlusSwitchUnavailable();
          }
        },
      },
    );
  };
  const checkoutProvider = providerFor('existing_product', configuration.purchasesEnabled);
  const oxyOneCheckoutProvider = providerFor('oxy_one', configuration.oxyOnePurchasesEnabled);

  const mappingFor = (priceId: string) => {
    const mappings = configuration.offers.filter((value) => value.providerPriceId === priceId);
    if (mappings.length !== 1) throw new Error('Peable personal offer mapping unavailable');
    return mappings[0];
  };
  /** The customer is Oxy's only if it carries this account's key. */
  const assertCustomerAccount = async (customerId: string, accountId: string) => {
    const customer = await client.customers.retrieve(customerId);
    if (
      'deleted' in customer ||
      customer.id !== customerId ||
      customer.metadata[PEABLE_CUSTOMER_ACCOUNT_KEY] !== accountId
    )
      throw new Error('Peable customer account differs');
  };

  async function sourceBySubscription(subscriptionId: string) {
    const [source] = await getDb()
      .select({ id: accessSubscriptionSources.id })
      .from(accessSubscriptionSources)
      .where(
        and(
          eq(accessSubscriptionSources.provider, 'peable'),
          eq(accessSubscriptionSources.providerSubscriptionId, subscriptionId),
          eq(accessSubscriptionSources.providerAccountRef, configuration.merchantId),
          eq(accessSubscriptionSources.mode, namespace.mode),
          eq(accessSubscriptionSources.environment, namespace.environment),
        ),
      );
    return source?.id;
  }

  async function loadContext(sourceId: string): Promise<PeablePersonalPaidContext> {
    await assertBillingDatabaseNamespace(getDb(), namespace);
    const [source] = await getDb()
      .select()
      .from(accessSubscriptionSources)
      .where(
        and(
          eq(accessSubscriptionSources.id, sourceId),
          eq(accessSubscriptionSources.provider, 'peable'),
          eq(accessSubscriptionSources.providerAccountRef, configuration.merchantId),
          eq(accessSubscriptionSources.mode, namespace.mode),
          eq(accessSubscriptionSources.environment, namespace.environment),
        ),
      );
    if (!source || source.payerAccountId !== source.beneficiaryAccountId)
      throw new Error('Peable personal source unavailable');
    const subscription = readNativeSubscription(
      await client.subscriptions.retrieve(source.providerSubscriptionId),
    );
    const mapping = mappingFor(subscription.priceId);
    if (
      subscription.id !== source.providerSubscriptionId ||
      subscription.livemode !== (namespace.mode === 'live') ||
      subscription.interval !== (mapping.interval ?? 'month') ||
      subscription.trialEnd !== null
    )
      throw new Error('Peable personal source binding differs');
    await assertCustomerAccount(subscription.customerId, source.payerAccountId);
    const origin = mapping.kind === 'existing_product' ? 'individual' : 'bundle';
    const segments = await getDb()
      .select()
      .from(accessOfferSegments)
      .where(
        and(
          eq(accessOfferSegments.subscriptionId, source.id),
          eq(accessOfferSegments.origin, origin),
          eq(accessOfferSegments.offerId, mapping.offerId),
          eq(accessOfferSegments.offerVersion, mapping.offerVersion),
        ),
      );
    if (!segments.length) throw new Error('Peable personal offer attribution unavailable');
    const catalogue = await loadProductBillingCatalogue();
    const prices = catalogue.prices.filter(
      (value) =>
        value.provider === 'peable' &&
        value.kind === (mapping.kind ?? 'oxy_one') &&
        value.offerKind === origin &&
        value.providerAccountId === configuration.merchantId &&
        value.mode === source.mode &&
        value.environment === source.environment &&
        value.offerId === mapping.offerId &&
        value.offerVersion === mapping.offerVersion &&
        value.priceId === mapping.providerPriceId &&
        value.amountMinorUnits === (mapping.amountMinorUnits ?? 2999) &&
        value.currency.toUpperCase() === 'USD' &&
        value.interval === (mapping.interval ?? 'month'),
    );
    if (prices.length !== 1) throw new Error('Peable personal price authority unavailable');
    return {
      accountId: source.payerAccountId,
      customerId: subscription.customerId,
      subscriptionId: source.providerSubscriptionId,
      priceId: mapping.providerPriceId,
      merchantId: configuration.merchantId,
      appId: configuration.applicationId,
      ...namespace,
      offerId: mapping.offerId,
      offerVersion: mapping.offerVersion,
      amountMinorUnits: prices[0].amountMinorUnits,
      interval: mapping.interval ?? 'month',
      origin: prices[0].offerKind,
    };
  }

  async function intentWhere(condition: ReturnType<typeof eq>) {
    const [intent] = await getDb()
      .select()
      .from(personalPlanCheckoutIntents)
      .where(
        and(
          condition,
          eq(personalPlanCheckoutIntents.priceProvider, 'peable'),
          eq(personalPlanCheckoutIntents.providerAccountRef, configuration.merchantId),
          eq(personalPlanCheckoutIntents.mode, namespace.mode),
          eq(personalPlanCheckoutIntents.environment, namespace.environment),
        ),
      );
    return intent;
  }

  /** The subscription a completed session started: the engine stamps the
   * session on it, and it must be this customer's. */
  async function subscriptionForSession(sessionId: string, customerId: string) {
    const found = await client.subscriptions.search({
      query: `metadata['checkout_session']:'${sessionId}'`,
      limit: 2,
    });
    if (found.has_more || found.data.length > 1)
      throw new Error('Peable checkout subscription is ambiguous');
    if (!found.data[0]) return undefined;
    const subscription = readNativeSubscription(found.data[0]);
    if (subscription.checkoutSessionId !== sessionId || subscription.customerId !== customerId)
      throw new Error('Peable checkout subscription binding differs');
    return subscription;
  }

  type CheckoutIntent = NonNullable<Awaited<ReturnType<typeof intentWhere>>>;

  /** A crash after Peable created the session but before Oxy stored it: adopt
   * the session this intent made rather than opening a second one. */
  async function adoptLostSession(intent: CheckoutIntent) {
    if (!intent.customerRef) return false;
    const session = await findSessionByReference(client, {
      customerId: intent.customerRef,
      createdAt: intent.createdAt,
      reference: intent.id,
      label: 'checkout',
    });
    if (!session) return false;
    await getDb()
      .update(personalPlanCheckoutIntents)
      .set({
        providerSessionId: session.id,
        providerSessionExpiresAt: new Date(peableInstantToIso(session.expires_at)),
        checkoutUrl: session.url,
        state: 'pending',
      })
      .where(
        and(
          eq(personalPlanCheckoutIntents.id, intent.id),
          isNull(personalPlanCheckoutIntents.providerSessionId),
          inArray(personalPlanCheckoutIntents.state, ['reserved', 'pending']),
        ),
      );
    return true;
  }

  async function closeCheckout(intent: CheckoutIntent, reason: 'expired' | 'canceled') {
    await closePersonalPlanCheckoutFromProvider({
      intentId: intent.id,
      subjectAccountId: intent.subjectAccountId,
      providerSessionId: intent.providerSessionId,
      providerAccountRef: configuration.merchantId,
      ...namespace,
      reason,
    });
    announceAccessChange(intent.subjectAccountId);
  }

  /** The invoice a checkout's subscription started with. */
  async function firstInvoice(subscriptionId: string) {
    const invoices = await client.invoices.list({ subscription: subscriptionId, limit: 100 });
    const initial = invoices.data.filter(
      (invoice) => invoice.billing_reason === 'subscription_create',
    );
    if (initial.length !== 1) throw new Error('Peable initial invoice unavailable');
    return initial[0];
  }

  async function recoverCheckout(intentId: string) {
    if (!configuration.recoveryEnabled && !configuration.eventsEnabled)
      throw new Error('Peable recovery disabled');
    await assertBillingDatabaseNamespace(getDb(), namespace);
    const intent = await intentWhere(eq(personalPlanCheckoutIntents.id, intentId));
    if (!intent) throw new Error('Peable checkout intent unavailable');
    if (intent.state === 'fulfilled') {
      if (intent.switchFromSourceId && !intent.switchCompletedAt && intent.fulfilledSourceId)
        await settlePeableMentionPlusSwitch(
          client,
          intent,
          await loadContext(intent.fulfilledSourceId),
          loadContext,
          clock,
        );
      return { status: 'no_invoice' as const };
    }
    if (intent.state === 'closed') return { status: 'no_invoice' as const };
    const snapshot = personalCheckoutSnapshotFromIntent(intent);
    if (!intent.providerSessionId) {
      if (await adoptLostSession(intent)) return { status: 'checkout_pending' as const };
      const provider =
        (intent.offerKind === 'bundle' ? oxyOneCheckoutProvider : checkoutProvider) ??
        (process.env.NODE_ENV === 'test' ? dependencies.checkoutProvider : undefined);
      if (provider) await resumePersonalPlanCheckout(intent.id, { provider, now: clock() });
      return { status: 'checkout_pending' as const };
    }
    if (
      !snapshot ||
      snapshot.applicationId !== configuration.applicationId ||
      snapshot.merchantId !== configuration.merchantId ||
      snapshot.mode !== namespace.mode ||
      snapshot.environment !== namespace.environment
    )
      throw new Error('Peable checkout snapshot unavailable or differs');
    await assertPeableBillingMerchant(client, configuration);
    const session = await client.checkout.sessions.retrieve(intent.providerSessionId);
    if (
      session.id !== intent.providerSessionId ||
      session.mode !== 'subscription' ||
      session.client_reference_id !== intent.id ||
      peableReference(session.customer) !== snapshot.customerId
    )
      throw new Error('Peable checkout session binding differs');
    if (session.status === 'open') return { status: 'checkout_pending' as const };
    const subscription = await subscriptionForSession(session.id, snapshot.customerId);
    if (!subscription) {
      if (session.status !== 'expired') return { status: 'checkout_pending' as const };
      await closeCheckout(intent, 'expired');
      return { status: 'no_invoice' as const };
    }
    if (
      subscription.priceId !== snapshot.priceId ||
      subscription.livemode !== (namespace.mode === 'live') ||
      subscription.interval !== intent.billingInterval ||
      subscription.trialEnd !== null
    )
      throw new Error('Peable checkout subscription binding differs');
    // The checkout owns its immutable first invoice; the latest invoice may
    // already be a renewal when a delayed completion is recovered.
    const initial = await firstInvoice(subscription.id);
    // The payer confirmed but never paid, and Peable gave up on the invoice: a
    // void invoice can never be paid, so this checkout is over.
    if (initial.status === 'void') {
      await closeCheckout(intent, 'expired');
      return { status: 'no_invoice' as const };
    }
    const result = await reconcilePeablePersonalInvoiceState(
      client,
      {
        accountId: snapshot.subjectAccountId,
        customerId: snapshot.customerId,
        subscriptionId: subscription.id,
        priceId: snapshot.priceId,
        merchantId: snapshot.merchantId,
        appId: snapshot.applicationId,
        ...namespace,
        offerId: snapshot.offerId,
        offerVersion: snapshot.offerVersion,
        checkoutIntentId: intent.id,
        amountMinorUnits: intent.amountMinorUnits,
        interval: intent.billingInterval,
        origin: intent.offerKind,
      },
      initial.id,
      clock,
    );
    if (intent.switchFromSourceId && (result.status === 'recorded' || result.status === 'replayed'))
      await recoverCheckout(intent.id);
    // After the plan switch too: the client reads the outcome of both at once.
    return announcedWhenRecorded(snapshot.subjectAccountId, result);
  }

  /** Call off what the payer left unpaid in an ended or ending checkout: the
   * open session, or the first invoice of a subscription they confirmed and did
   * not pay. A payment Peable is already moving is left to settle. */
  async function callOffUnpaid(intent: CheckoutIntent, sessionId: string) {
    await expireOpenSession(client, sessionId);
    if (!intent.customerRef) return;
    const subscription = await subscriptionForSession(sessionId, intent.customerRef);
    if (!subscription) return;
    const invoice = await firstInvoice(subscription.id);
    if (invoice.status !== 'open' && invoice.status !== 'uncollectible') return;
    const paymentId = peableReference(invoice.payment_intent);
    if (paymentId) {
      const payment = await client.paymentIntents.retrieve(paymentId);
      if (!DEAD_PAYMENT_STATUSES.has(payment.status)) return;
    }
    await client.invoices.voidInvoice(invoice.id);
  }

  /**
   * The account is closing: end every checkout it left unpaid, from what Peable
   * says each one is, and record any it did pay. Never opens a session. What is
   * still `pending` afterwards has a payment on its way.
   */
  async function releaseUnpaidCheckouts(accountId: string) {
    const held = await getDb()
      .select({ id: personalPlanCheckoutIntents.id })
      .from(personalPlanCheckoutIntents)
      .where(
        and(
          eq(personalPlanCheckoutIntents.subjectAccountId, accountId),
          or(
            inArray(personalPlanCheckoutIntents.state, ['reserved', 'pending']),
            and(
              eq(personalPlanCheckoutIntents.state, 'fulfilled'),
              isNotNull(personalPlanCheckoutIntents.switchFromSourceId),
              isNull(personalPlanCheckoutIntents.switchCompletedAt),
            ),
          ),
        ),
      );
    for (const { id } of held) {
      let intent = await intentWhere(eq(personalPlanCheckoutIntents.id, id));
      if (!intent) throw new Error('Peable checkout intent unavailable');
      if (!intent.providerSessionId && intent.state !== 'fulfilled') {
        await assertBillingDatabaseNamespace(getDb(), namespace);
        await assertPeableBillingMerchant(client, configuration);
        if (!(await adoptLostSession(intent))) {
          await closeCheckout(intent, 'canceled');
          continue;
        }
      }
      await recoverCheckout(id);
      intent = await intentWhere(eq(personalPlanCheckoutIntents.id, id));
      if (intent?.state !== 'pending' || !intent.providerSessionId) continue;
      await callOffUnpaid(intent, intent.providerSessionId);
      await recoverCheckout(id);
    }
    await creditPacks.releaseUnpaid(accountId);
  }

  /** A subscription Oxy has no source for yet is either one its checkout is
   * still recording, or not Oxy's. */
  async function recoverUnrecordedSubscription(subscriptionId: string) {
    const subscription = readNativeSubscription(
      await client.subscriptions.retrieve(subscriptionId),
    );
    if (!subscription.checkoutSessionId) return ignored;
    const intent = await intentWhere(
      eq(personalPlanCheckoutIntents.providerSessionId, subscription.checkoutSessionId),
    );
    if (!intent) return ignored;
    return recoverCheckout(intent.id);
  }

  async function reconcileInvoice(invoiceId: string) {
    const invoice = await client.invoices.retrieve(invoiceId);
    const subscriptionId = peableReference(invoice.subscription);
    if (!subscriptionId) return ignored;
    const sourceId = await sourceBySubscription(subscriptionId);
    if (!sourceId) return recoverUnrecordedSubscription(subscriptionId);
    const context = await loadContext(sourceId);
    const result = await reconcilePeablePersonalInvoiceState(client, context, invoiceId, clock);
    if (
      context.origin === 'bundle' &&
      (result.status === 'recorded' || result.status === 'replayed')
    ) {
      const intent = await intentWhere(eq(personalPlanCheckoutIntents.initialInvoiceId, invoiceId));
      if (intent?.switchFromSourceId && !intent.switchCompletedAt) await recoverCheckout(intent.id);
    }
    return announcedWhenRecorded(context.accountId, result);
  }

  async function handleEvent(event: WebhookEvent) {
    await assertBillingDatabaseNamespace(getDb(), namespace);
    if (event.livemode !== (namespace.mode === 'live'))
      throw new Error('Peable event mode differs');
    const object = event.data.object as { id?: unknown; client_reference_id?: unknown };
    const objectId = typeof object.id === 'string' ? object.id : undefined;
    if (!objectId) return ignored;
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.expired':
      case 'checkout.session.async_payment_succeeded':
      case 'checkout.session.async_payment_failed': {
        if (
          typeof object.client_reference_id === 'string' &&
          (await creditPacks.receive(object.client_reference_id, objectId))
        )
          return { status: 'recorded' as const };
        const intent =
          (await intentWhere(eq(personalPlanCheckoutIntents.providerSessionId, objectId))) ??
          (typeof object.client_reference_id === 'string'
            ? await intentWhere(eq(personalPlanCheckoutIntents.id, object.client_reference_id))
            : undefined);
        // Never trust the reference alone: the session read inside the
        // recovery must name this intent and its customer.
        return intent ? recoverCheckout(intent.id) : ignored;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed': {
        const sourceId = await sourceBySubscription(objectId);
        if (!sourceId) return recoverUnrecordedSubscription(objectId);
        const context = await loadContext(sourceId);
        return announcedWhenRecorded(
          context.accountId,
          await reconcilePeablePersonalSubscriptionState(client, context, sourceId, clock),
        );
      }
      case 'invoice.paid':
      case 'invoice.payment_failed':
      case 'invoice.voided':
      case 'invoice.marked_uncollectible':
        return reconcileInvoice(objectId);
      case 'charge.refunded':
      case 'refund.created':
      case 'refund.updated':
      case 'refund.failed': {
        const paymentIntentId = peableReference(
          (event.data.object as { payment_intent?: string | { id: string } | null }).payment_intent,
        );
        if (!paymentIntentId) return ignored;
        const payment = await client.paymentIntents.retrieve(paymentIntentId);
        const invoiceId = payment.metadata.invoice;
        return invoiceId ? reconcileInvoice(invoiceId) : ignored;
      }
      default:
        return ignored;
    }
  }

  return {
    configuration,
    management: { configuration, client },
    checkoutProvider,
    oxyOneCheckoutProvider,
    creditPacks,
    recoverWithdrawals: () =>
      processMentionPlusWithdrawals({ client, contextFor: loadContext }, clock()),
    recoverCheckout,
    releaseUnpaidCheckouts,
    /** One signed delivery. The SDK verifies the signature and the timestamp
     * window before anything is read; the event then only names objects. */
    async receive(rawBody: string, signature: string) {
      if (!configuration.eventsEnabled || !webhookSecret) throw new Error('Peable events disabled');
      if (Buffer.byteLength(rawBody) > 1_048_576) throw new Error('Peable event body too large');
      const event = client.webhooks.constructEvent(rawBody, signature, webhookSecret);
      return handleEvent(event);
    },
    async recover(sourceId: string) {
      if (!configuration.recoveryEnabled) throw new Error('Peable recovery disabled');
      const context = await loadContext(sourceId);
      const subscription = readNativeSubscription(
        await client.subscriptions.retrieve(context.subscriptionId),
      );
      return announcedWhenRecorded(
        context.accountId,
        subscription.latestInvoiceId
          ? await reconcilePeablePersonalInvoiceState(
              client,
              context,
              subscription.latestInvoiceId,
              clock,
            )
          : await reconcilePeablePersonalSubscriptionState(client, context, sourceId, clock),
      );
    },
  };
}

type PeablePersonalRuntime = ReturnType<typeof createPeablePersonalRuntime>;
let runtime: PeablePersonalRuntime | undefined;
let disposeRuntimeClient: (() => void) | undefined;
let recoveryTimer: ReturnType<typeof setInterval> | undefined;
interface PeablePersonalRecoverySummary {
  scanned: number;
  completed: number;
  deferred: number;
  batchDeferred: boolean;
}
let recoveryInFlight: Promise<PeablePersonalRecoverySummary> | undefined;
let recoveryCursor: string | undefined;
let checkoutRecoveryCursor: string | undefined;
export function getPeablePersonalRuntime() {
  return runtime;
}

export async function initializePeablePersonalRuntime(
  dependencies: { client?: Peable; oxy?: PeableOxyHost } = {},
) {
  if (process.env.OXY_ONE_PEABLE_RUNTIME_ENABLED !== 'true') return;
  if (runtime) return;
  assertPeableBillingWorkloadConfiguration(!!dependencies.client || !!dependencies.oxy);
  const path = process.env.OXY_ONE_PEABLE_RUNTIME_FILE;
  if (!path) throw new Error('Peable personal runtime unconfigured');
  const configuration = peablePersonalRuntimeConfigurationSchema.parse(
    JSON.parse(await readFile(path, 'utf8')),
  );
  await assertBillingDatabaseNamespace(getDb(), configuration.namespace);
  const owned = dependencies.client ? undefined : createPeableBillingClient(dependencies.oxy);
  const client = dependencies.client ?? owned?.client;
  if (!client) throw new Error('Peable billing workload unavailable');
  try {
    const created = createPeablePersonalRuntime(
      client,
      configuration,
      process.env.OXY_ONE_PEABLE_WEBHOOK_SECRET,
    );
    await assertPeableBillingMerchant(client, configuration);
    runtime = created;
    disposeRuntimeClient = owned?.dispose;
  } catch (error) {
    owned?.dispose();
    throw error;
  }
  if (configuration.recoveryEnabled) {
    recoveryTimer = setInterval(() => {
      if (recoveryInFlight) return;
      recoveryInFlight = recoverPeablePersonalSources().finally(() => {
        recoveryInFlight = undefined;
      });
    }, configuration.recoveryIntervalMilliseconds);
    recoveryTimer.unref();
  }
}

let startRetryTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * The boot entry. A runtime that cannot start — Peable unreachable, the
 * workload's merchant readback refused, a bad file — must not keep the identity
 * API from serving: every Oxy app calls it fail-closed, and Peable's outage would
 * otherwise become Oxy's on the next task start. Purchases stay unavailable (no
 * checkout provider, so every catalogue answers `purchase: unavailable`) and the
 * start is retried until it succeeds; each failure is logged at error level.
 */
export async function startPeablePersonalRuntime(
  options: {
    retryMilliseconds?: number;
    dependencies?: Parameters<typeof initializePeablePersonalRuntime>[0];
  } = {},
): Promise<void> {
  const retryMilliseconds = options.retryMilliseconds ?? 60_000;
  try {
    await initializePeablePersonalRuntime(options.dependencies);
  } catch (error) {
    logger.error('Peable personal runtime failed to start; purchases unavailable, retrying', {
      error: error instanceof Error ? error.message : String(error),
      retryMilliseconds,
    });
    if (startRetryTimer) clearTimeout(startRetryTimer);
    startRetryTimer = setTimeout(() => {
      startRetryTimer = undefined;
      void startPeablePersonalRuntime(options);
    }, retryMilliseconds);
    startRetryTimer.unref();
  }
}

/** Why a recovery step was deferred: the thrown message, or the incomplete status it returned. */
function deferralReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function recoverPeablePersonalSources(): Promise<PeablePersonalRecoverySummary> {
  const summary = { scanned: 0, completed: 0, deferred: 0, batchDeferred: false };
  if (!runtime?.configuration.recoveryEnabled) return summary;
  const configured = runtime;
  try {
    const consumerRecovery = await Promise.allSettled([
      configured.recoverWithdrawals(),
      configured.creditPacks.recover(),
    ]);
    if (consumerRecovery.some((result) => result.status === 'rejected')) {
      summary.batchDeferred = true;
      logger.warn('Peable consumer billing recovery deferred');
    }
    const intents = await getDb()
      .select({ id: personalPlanCheckoutIntents.id })
      .from(personalPlanCheckoutIntents)
      .where(
        and(
          eq(personalPlanCheckoutIntents.priceProvider, 'peable'),
          eq(personalPlanCheckoutIntents.providerAccountRef, configured.configuration.merchantId),
          eq(personalPlanCheckoutIntents.mode, configured.configuration.namespace.mode),
          eq(
            personalPlanCheckoutIntents.environment,
            configured.configuration.namespace.environment,
          ),
          or(
            inArray(personalPlanCheckoutIntents.state, ['reserved', 'pending']),
            and(
              eq(personalPlanCheckoutIntents.state, 'fulfilled'),
              isNotNull(personalPlanCheckoutIntents.switchFromSourceId),
              isNull(personalPlanCheckoutIntents.switchCompletedAt),
            ),
          ),
          checkoutRecoveryCursor
            ? gt(personalPlanCheckoutIntents.id, checkoutRecoveryCursor)
            : undefined,
        ),
      )
      .orderBy(asc(personalPlanCheckoutIntents.id))
      .limit(50);
    summary.scanned += intents.length;
    for (const intent of intents) {
      try {
        assertPeablePersonalReconciliationComplete(await configured.recoverCheckout(intent.id));
        summary.completed++;
      } catch (error) {
        summary.deferred++;
        logger.warn('Peable personal checkout recovery deferred', {
          intentId: intent.id,
          reason: deferralReason(error),
        });
      }
      checkoutRecoveryCursor = intent.id;
    }
    if (intents.length < 50) checkoutRecoveryCursor = undefined;
    const sources = await getDb()
      .select({ id: accessSubscriptionSources.id })
      .from(accessSubscriptionSources)
      .where(
        and(
          eq(accessSubscriptionSources.provider, 'peable'),
          eq(accessSubscriptionSources.providerAccountRef, configured.configuration.merchantId),
          eq(accessSubscriptionSources.mode, configured.configuration.namespace.mode),
          eq(accessSubscriptionSources.environment, configured.configuration.namespace.environment),
          recoveryCursor ? gt(accessSubscriptionSources.id, recoveryCursor) : undefined,
        ),
      )
      .orderBy(asc(accessSubscriptionSources.id))
      .limit(50);
    summary.scanned += sources.length;
    for (const source of sources) {
      try {
        assertPeablePersonalReconciliationComplete(await configured.recover(source.id));
        summary.completed++;
      } catch (error) {
        summary.deferred++;
        logger.warn('Peable personal source recovery deferred', {
          sourceId: source.id,
          reason: deferralReason(error),
        });
      }
      // Advance through every source fairly, including deferred work; wrapping
      // the scan retries it without trapping all other sources behind one item.
      recoveryCursor = source.id;
    }
    if (sources.length < 50) recoveryCursor = undefined;
  } catch {
    summary.batchDeferred = true;
    logger.warn('Peable personal recovery batch deferred');
  }
  return summary;
}
export async function stopPeablePersonalRuntime() {
  if (startRetryTimer) clearTimeout(startRetryTimer);
  startRetryTimer = undefined;
  if (recoveryTimer) clearInterval(recoveryTimer);
  recoveryTimer = undefined;
  await recoveryInFlight;
  runtime = undefined;
  disposeRuntimeClient?.();
  disposeRuntimeClient = undefined;
  await stopPeablePersonalManagement();
  recoveryCursor = undefined;
  checkoutRecoveryCursor = undefined;
}
