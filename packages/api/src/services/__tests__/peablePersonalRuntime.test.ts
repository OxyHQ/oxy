import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import {
  accessGrants,
  accessProviderRefunds,
  accessSubscriptionSources,
  personalPlanCheckoutIntents,
} from '../../db/schema';
import { logger } from '../../utils/logger';
import { closeIO, initializeIO } from '../../utils/socket';
import { nativePeable } from '../__fixtures__/nativePeable';
import { productAccessFixture } from '../__fixtures__/productAccessFixtures';
import {
  EMPTY_PRODUCT_BILLING_CATALOGUE,
  productBillingCatalogueSchema,
} from '../productBillingCatalogue.service';
import {
  createPeablePersonalRuntime,
  getPeablePersonalRuntime,
  initializePeablePersonalRuntime,
  peablePersonalRuntimeConfigurationSchema,
  recoverPeablePersonalSources,
  startPeablePersonalRuntime,
  stopPeablePersonalRuntime,
} from '../peablePersonalRuntime.service';
import { startPersonalPlanCheckout } from '../personalPlanCheckout.service';
import { cancelStoredPeablePersonalSource } from '../peablePersonalManagement.service';

beforeAll(connectPostgres);
afterEach(stopPeablePersonalRuntime);
afterEach(closeIO);
afterAll(closePostgres);

const SECRET = 'whsec_fixture';
const DAY = 86_400;
const unixNow = () => Math.floor(Date.now() / 1000);
let directories: string[] = [];
const previousCatalogue = process.env.BILLING_PRODUCT_CATALOGUE_FILE;
afterEach(async () => {
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
  directories = [];
  if (previousCatalogue === undefined) delete process.env.BILLING_PRODUCT_CATALOGUE_FILE;
  else process.env.BILLING_PRODUCT_CATALOGUE_FILE = previousCatalogue;
});

async function fixture(options: { recoveryEnabled?: boolean } = {}) {
  const f = await productAccessFixture();
  const merchant = {
    id: `merch_${randomUUID().replaceAll('-', '_')}`,
    oxy_app_id: f.app.id,
    environment: 'production',
  };
  const peable = nativePeable({ merchant, livemode: true });
  const price = peable.price({ unitAmount: 2999, interval: 'month' });
  const offer = f.offers[0];
  const catalogue = productBillingCatalogueSchema.parse({
    ...EMPTY_PRODUCT_BILLING_CATALOGUE,
    products: f.products,
    offers: f.offers,
    personalPlans: [
      {
        offerId: offer.id,
        offerVersion: 1,
        displayName: 'Synthetic bundle',
        kind: 'oxy_one',
        audience: 'personal',
        benefitNames: ['Synthetic first', 'Synthetic second'],
        price: {
          currency: 'USD',
          amountMinorUnits: 2999,
          interval: 'month',
          trial: 'none',
          taxTreatment: 'inclusive',
          merchantTotal: 'final',
        },
      },
    ],
    prices: [
      {
        priceId: price.id,
        provider: 'peable',
        providerAccountId: merchant.id,
        mode: 'live',
        environment: 'production',
        offerId: offer.id,
        offerVersion: 1,
        validFrom: '2026-01-01T00:00:00.000Z',
        validUntil: null,
        currency: 'usd',
        amountMinorUnits: 2999,
        offerKind: 'bundle',
        kind: 'oxy_one',
      },
    ],
  });
  const directory = await mkdtemp(join(tmpdir(), 'peable-native-runtime-'));
  directories.push(directory);
  const cataloguePath = join(directory, 'catalogue.json');
  await writeFile(cataloguePath, JSON.stringify(catalogue));
  process.env.BILLING_PRODUCT_CATALOGUE_FILE = cataloguePath;
  const configuration = peablePersonalRuntimeConfigurationSchema.parse({
    merchantId: merchant.id,
    applicationId: f.app.id,
    namespace: { mode: 'live', environment: 'production' },
    offers: [{ offerId: offer.id, offerVersion: 1, providerPriceId: price.id }],
    portalReturnUrl: 'https://accounts.oxy.so/payments',
    purchasesEnabled: false,
    oxyOnePurchasesEnabled: true,
    checkout: { returnUrl: 'https://accounts.oxy.so/payments' },
    eventsEnabled: true,
    recoveryEnabled: options.recoveryEnabled ?? false,
    recoveryIntervalMilliseconds: 60_000,
  });
  const runtime = createPeablePersonalRuntime(peable.client, configuration, SECRET);
  const checkoutProvider = runtime.oxyOneCheckoutProvider;
  if (!checkoutProvider) throw new Error('checkout provider missing');
  const start = (key = randomUUID()) =>
    startPersonalPlanCheckout(
      f.payer,
      {
        expectedSubjectAccountId: f.payer,
        offerId: offer.id,
        offerVersion: 1,
        idempotencyKey: key,
      },
      { catalogue, provider: checkoutProvider },
    );
  const deliver = (type: string, object: object) =>
    runtime.receive(peable.event(type, object as Record<string, unknown>), `valid:${SECRET}`);
  const grants = async () =>
    getDb().select().from(accessGrants).where(eq(accessGrants.beneficiaryAccountId, f.payer));
  const intent = async () =>
    (
      await getDb()
        .select()
        .from(personalPlanCheckoutIntents)
        .where(eq(personalPlanCheckoutIntents.subjectAccountId, f.payer))
    )[0];
  const period = { start: unixNow() - 60, end: unixNow() + 30 * DAY };
  return {
    f,
    merchant,
    peable,
    price,
    configuration,
    runtime,
    start,
    deliver,
    grants,
    intent,
    period,
    catalogue,
  };
}

/** Start a checkout and let the payer complete it in Orbit. */
async function paidCheckout(t: Awaited<ReturnType<typeof fixture>>) {
  const result = await t.start();
  expect(result.state).toBe('pending');
  const pending = await t.intent();
  if (!pending.providerSessionId) throw new Error('session missing');
  const paid = t.peable.complete(pending.providerSessionId, t.period);
  return { pending, ...paid };
}

it('fulfills a completed checkout once from authoritative reads and replays without new rights', async () => {
  const t = await fixture();
  const { pending, invoice } = await paidCheckout(t);
  expect(await t.grants()).toHaveLength(0);
  const session = t.peable.raw.sessions.get(pending.providerSessionId as string);
  expect((await t.deliver('checkout.session.completed', session as object)).status).toBe(
    'recorded',
  );
  const fulfilled = await t.intent();
  expect(fulfilled.state).toBe('fulfilled');
  expect(fulfilled.initialInvoiceId).toBe(invoice.id);
  const granted = await t.grants();
  expect(granted.length).toBeGreaterThan(0);
  // Every redelivery, and the invoice's own event, is a replay of the same period.
  expect((await t.deliver('checkout.session.completed', session as object)).status).toBe(
    'no_invoice',
  );
  expect((await t.deliver('invoice.paid', invoice)).status).toBe('replayed');
  expect(await t.grants()).toHaveLength(granted.length);
});

/** A socket server stub that records which rooms were signalled and what the
 * database held for the payer's checkout intent at the moment of each emit. */
function signalRecorder(payer: string) {
  const emitted: { room: string; event: string; intentState?: string }[] = [];
  const reads: Promise<unknown>[] = [];
  initializeIO({
    to: (room: string) => ({
      emit: (event: string) => {
        const entry: { room: string; event: string; intentState?: string } = { room, event };
        emitted.push(entry);
        reads.push(
          getDb()
            .select({ state: personalPlanCheckoutIntents.state })
            .from(personalPlanCheckoutIntents)
            .where(eq(personalPlanCheckoutIntents.subjectAccountId, payer))
            .then(([row]) => {
              entry.intentState = row?.state;
            }),
        );
      },
    }),
  } as never);
  return { emitted, settled: () => Promise.all(reads) };
}

it('signals the payer once a settlement is committed, never on a replay or an ignored event', async () => {
  const t = await fixture();
  const signals = signalRecorder(t.f.payer);
  const { pending, invoice } = await paidCheckout(t);
  const session = t.peable.raw.sessions.get(pending.providerSessionId as string);
  expect((await t.deliver('checkout.session.completed', session as object)).status).toBe(
    'recorded',
  );
  await signals.settled();
  // Emitted after the commit: the intent was already fulfilled when it fired.
  expect(signals.emitted).toEqual([
    { room: `user:${t.f.payer}`, event: 'product_access_changed', intentState: 'fulfilled' },
  ]);
  expect((await t.deliver('invoice.paid', invoice)).status).toBe('replayed');
  expect((await t.deliver('customer.created', { id: 'cus_other' })).status).toBe('ignored');
  expect(signals.emitted).toHaveLength(1);
});

it('signals the payer when a checkout expires and when recovery records a payment', async () => {
  const t = await fixture();
  const signals = signalRecorder(t.f.payer);
  await t.start();
  const pending = await t.intent();
  t.peable.expire(pending.providerSessionId as string);
  await t.runtime.recoverCheckout(pending.id);
  await signals.settled();
  expect(signals.emitted.map((entry) => [entry.room, entry.intentState])).toEqual([
    [`user:${t.f.payer}`, 'closed'],
  ]);
  const paid = await fixture();
  const recovered = signalRecorder(paid.f.payer);
  const checkout = await paidCheckout(paid);
  await paid.runtime.recoverCheckout(checkout.pending.id);
  await recovered.settled();
  expect(recovered.emitted.map((entry) => entry.room)).toEqual([`user:${paid.f.payer}`]);
});

it('never fails a delivery because the signal could not be sent', async () => {
  const t = await fixture();
  initializeIO({
    to: () => {
      throw new Error('socket closed');
    },
  } as never);
  const { pending } = await paidCheckout(t);
  const session = t.peable.raw.sessions.get(pending.providerSessionId as string);
  expect((await t.deliver('checkout.session.completed', session as object)).status).toBe(
    'recorded',
  );
  expect((await t.intent()).state).toBe('fulfilled');
});

it('records a renewal invoice from its event against the persisted source', async () => {
  const t = await fixture();
  const { pending, subscription } = await paidCheckout(t);
  await t.runtime.recoverCheckout(pending.id);
  const renewal = t.peable.renew(subscription.id as string, {
    start: t.period.end,
    end: t.period.end + 30 * DAY,
    paidAt: unixNow(),
  });
  expect((await t.deliver('invoice.paid', renewal)).status).toBe('recorded');
  expect((await t.deliver('invoice.paid', renewal)).status).toBe('replayed');
});

it('refuses an invoice that does not charge the approved price and grants nothing', async () => {
  const t = await fixture();
  const { pending, invoice } = await paidCheckout(t);
  const stored = t.peable.raw.invoices.get(invoice.id as string);
  if (!stored) throw new Error('invoice missing');
  stored.amount_paid = '2998';
  stored.total = '2998';
  await expect(t.runtime.recoverCheckout(pending.id)).rejects.toThrow('approved offer');
  expect(await t.grants()).toHaveLength(0);
  expect((await t.intent()).state).toBe('pending');
});

it('revokes a fully refunded paid period and keeps a partial refund under review', async () => {
  const t = await fixture();
  const { pending, invoice } = await paidCheckout(t);
  await t.runtime.recoverCheckout(pending.id);
  expect((await t.grants()).length).toBeGreaterThan(0);
  const payment = t.peable.refund(invoice.id as string, '1000');
  await expect(
    t.deliver('charge.refunded', { id: 'ch_1', payment_intent: payment.id }),
  ).resolves.toMatchObject({ status: 'review_required' });
  t.peable.refund(invoice.id as string, '2999');
  expect(
    (await t.deliver('refund.updated', { id: 're_1', payment_intent: payment.id })).status,
  ).toMatch(/^(revoked|fenced)$/);
  const [fence] = await getDb()
    .select()
    .from(accessProviderRefunds)
    .where(eq(accessProviderRefunds.payerAccountId, t.f.payer));
  expect(fence.invoiceId).toBe(invoice.id);
});

it('does not fulfill a first invoice refunded before Oxy recorded it', async () => {
  const t = await fixture();
  const { pending, invoice } = await paidCheckout(t);
  t.peable.refund(invoice.id as string, '2999');
  await t.runtime.recoverCheckout(pending.id);
  expect(await t.grants()).toHaveLength(0);
});

it('closes only an exact expired session that started no subscription', async () => {
  const t = await fixture();
  await t.start();
  const pending = await t.intent();
  t.peable.expire(pending.providerSessionId as string);
  const session = t.peable.raw.sessions.get(pending.providerSessionId as string);
  expect((await t.deliver('checkout.session.expired', session as object)).status).toBe(
    'no_invoice',
  );
  const closed = await t.intent();
  expect(closed.state).toBe('closed');
  expect(closed.closedReason).toBe('expired');
});

it('keeps an open or unpaid checkout pending', async () => {
  const t = await fixture();
  await t.start();
  const pending = await t.intent();
  expect(await t.runtime.recoverCheckout(pending.id)).toEqual({ status: 'checkout_pending' });
  t.peable.complete(pending.providerSessionId as string, { ...t.period, paidAt: null });
  expect(await t.runtime.recoverCheckout(pending.id)).toEqual({ status: 'no_invoice' });
  expect(await t.grants()).toHaveLength(0);
  expect((await t.intent()).state).toBe('pending');
});

it('closes a confirmed checkout once Peable voids the invoice nobody paid', async () => {
  const t = await fixture();
  await t.start();
  const pending = await t.intent();
  const sessionId = pending.providerSessionId as string;
  const { subscription, invoice } = t.peable.complete(sessionId, { ...t.period, paidAt: null });
  t.peable.expire(sessionId);
  await t.runtime.recoverCheckout(pending.id);
  expect((await t.intent()).state).toBe('pending');
  t.peable.setSubscription(subscription.id as string, { status: 'incomplete_expired' });
  const row = t.peable.raw.invoices.get(invoice.id);
  if (!row) throw new Error('invoice missing');
  row.status = 'void';
  expect(await t.runtime.recoverCheckout(pending.id)).toEqual({ status: 'no_invoice' });
  expect(await t.intent()).toMatchObject({ state: 'closed', closedReason: 'expired' });
});

describe('releasing the checkouts of an account that is closing', () => {
  it('expires an abandoned open session at Peable, then closes the intent', async () => {
    const t = await fixture();
    await t.start();
    const pending = await t.intent();
    await t.runtime.releaseUnpaidCheckouts(t.f.payer);
    expect(t.peable.raw.sessions.get(pending.providerSessionId as string)?.status).toBe('expired');
    expect(await t.intent()).toMatchObject({ state: 'closed', closedReason: 'expired' });
    // Nothing left to release, and no session was opened along the way.
    await t.runtime.releaseUnpaidCheckouts(t.f.payer);
    expect(t.peable.raw.sessions.size).toBe(1);
  });

  it('adopts and expires a session whose response was lost', async () => {
    const t = await fixture();
    await t.start();
    const pending = await t.intent();
    await getDb()
      .update(personalPlanCheckoutIntents)
      .set({
        state: 'reserved',
        providerSessionId: null,
        checkoutUrl: null,
        providerSessionExpiresAt: null,
      })
      .where(eq(personalPlanCheckoutIntents.id, pending.id));
    await t.runtime.releaseUnpaidCheckouts(t.f.payer);
    expect(t.peable.raw.sessions.get(pending.providerSessionId as string)?.status).toBe('expired');
    expect((await t.intent()).state).toBe('closed');
  });

  it('closes a reservation Peable has no session for without opening one', async () => {
    const t = await fixture();
    const create = jest.spyOn(t.peable.client.checkout.sessions, 'create');
    create.mockRejectedValueOnce(new Error('never reached Peable'));
    await expect(t.start()).rejects.toThrow('never reached Peable');
    expect((await t.intent()).state).toBe('reserved');
    create.mockClear();
    await t.runtime.releaseUnpaidCheckouts(t.f.payer);
    expect(create).not.toHaveBeenCalled();
    expect(await t.intent()).toMatchObject({ state: 'closed', closedReason: 'canceled' });
  });

  it('calls off a payment the payer confirmed and did not finish', async () => {
    const t = await fixture();
    await t.start();
    const pending = await t.intent();
    const sessionId = pending.providerSessionId as string;
    const { invoice } = t.peable.complete(sessionId, { ...t.period, paidAt: null });
    const session = t.peable.raw.sessions.get(sessionId);
    if (!session) throw new Error('session missing');
    session.status = 'open';
    await t.runtime.releaseUnpaidCheckouts(t.f.payer);
    expect(session.status).toBe('expired');
    expect(t.peable.raw.payments.get(invoice.payment_intent as string)?.status).toBe('canceled');
    expect(t.peable.raw.invoices.get(invoice.id)?.status).toBe('void');
    expect((await t.intent()).state).toBe('closed');
  });

  it('keeps holding while a payment is settling, and records it once it is paid', async () => {
    const t = await fixture();
    await t.start();
    const pending = await t.intent();
    const sessionId = pending.providerSessionId as string;
    const { subscription, invoice } = t.peable.complete(sessionId, { ...t.period, paidAt: null });
    const payment = t.peable.raw.payments.get(invoice.payment_intent as string);
    const row = t.peable.raw.invoices.get(invoice.id);
    if (!payment || !row) throw new Error('payment missing');
    payment.status = 'processing';
    await t.runtime.releaseUnpaidCheckouts(t.f.payer);
    expect(row.status).toBe('open');
    expect((await t.intent()).state).toBe('pending');
    Object.assign(payment, {
      status: 'succeeded',
      amount_received: payment.amount,
      latest_charge: 'ch_settled',
    });
    Object.assign(row, {
      status: 'paid',
      amount_paid: row.amount_due,
      amount_remaining: '0',
      status_transitions: { paid_at: t.period.start },
    });
    t.peable.setSubscription(subscription.id as string, { status: 'active' });
    await t.runtime.releaseUnpaidCheckouts(t.f.payer);
    expect((await t.intent()).state).toBe('fulfilled');
  });

  it('releases nothing when Peable cannot answer', async () => {
    const t = await fixture();
    await t.start();
    jest
      .spyOn(t.peable.client.checkout.sessions, 'expire')
      .mockRejectedValueOnce(new Error('unreachable'));
    await expect(t.runtime.releaseUnpaidCheckouts(t.f.payer)).rejects.toThrow('unreachable');
    expect((await t.intent()).state).toBe('pending');
  });
});

it('rejects a session that is not the intent’s before reading any invoice', async () => {
  const t = await fixture();
  await t.start();
  const pending = await t.intent();
  const session = t.peable.raw.sessions.get(pending.providerSessionId as string);
  if (!session) throw new Error('session missing');
  session.client_reference_id = 'another_intent';
  const invoices = jest.spyOn(t.peable.client.invoices, 'list');
  await expect(t.runtime.recoverCheckout(pending.id)).rejects.toThrow('binding differs');
  expect(invoices).not.toHaveBeenCalled();
});

it('adopts a session created before a crash instead of opening a second one', async () => {
  const t = await fixture();
  const create = jest.spyOn(t.peable.client.checkout.sessions, 'create');
  const lost = jest
    .spyOn(
      t.runtime.oxyOneCheckoutProvider as NonNullable<typeof t.runtime.oxyOneCheckoutProvider>,
      'create',
    )
    .mockImplementationOnce(async (input) => {
      await t.peable.client.checkout.sessions.create(
        {
          mode: 'subscription',
          customer: input.snapshot?.customerId,
          line_items: [{ price: t.price.id, quantity: 1 }],
          client_reference_id: input.intentId,
        },
        { idempotencyKey: input.idempotencyKey },
      );
      throw new Error('response lost');
    });
  await expect(t.start()).rejects.toThrow('response lost');
  expect(lost).toHaveBeenCalledTimes(1);
  const reserved = await t.intent();
  expect(reserved.providerSessionId).toBeNull();
  expect(await t.runtime.recoverCheckout(reserved.id)).toEqual({ status: 'checkout_pending' });
  const adopted = await t.intent();
  expect(adopted.providerSessionId).toMatch(/^cs_/);
  expect(adopted.checkoutUrl).toMatch(/^https:\/\//);
  expect(create).toHaveBeenCalledTimes(1);
});

it('reconciles a scheduled cancellation from the subscription and never grants from it', async () => {
  const t = await fixture();
  const { pending, subscription } = await paidCheckout(t);
  await t.runtime.recoverCheckout(pending.id);
  const before = (await t.grants()).length;
  t.peable.setSubscription(subscription.id as string, { cancel_at_period_end: true });
  expect((await t.deliver('customer.subscription.updated', { id: subscription.id })).status).toBe(
    'updated',
  );
  const [source] = await getDb()
    .select()
    .from(accessSubscriptionSources)
    .where(eq(accessSubscriptionSources.providerSubscriptionId, subscription.id as string));
  expect(source.cancelAtPeriodEnd).toBe(true);
  expect(await t.grants()).toHaveLength(before);
});

it('cancels and opens the portal for the named source through native objects only', async () => {
  const t = await fixture();
  const { pending, subscription } = await paidCheckout(t);
  await t.runtime.recoverCheckout(pending.id);
  const [source] = await getDb()
    .select()
    .from(accessSubscriptionSources)
    .where(eq(accessSubscriptionSources.providerSubscriptionId, subscription.id as string));
  const management = t.runtime.management;
  await expect(
    cancelStoredPeablePersonalSource(t.f.owner, source.id, 'action_0001', { management }),
  ).rejects.toMatchObject({ statusCode: 404 });
  expect(
    await cancelStoredPeablePersonalSource(t.f.payer, source.id, 'action_0001', { management }),
  ).toEqual({ sourceId: source.id, cancelAtPeriodEnd: true });
  const { openPeablePersonalPortal } = await import('../peablePersonalManagement.service');
  const portal = await openPeablePersonalPortal(t.f.payer, source.id, { management });
  expect(portal.url).toMatch(/^https:\/\/checkout\.peable\.to\/portal\//);
  await expect(
    openPeablePersonalPortal(t.f.owner, source.id, { management }),
  ).rejects.toMatchObject({ statusCode: 404 });
});

it('refuses an unsigned delivery before any read and ignores events it does not act on', async () => {
  const t = await fixture();
  const retrieve = jest.spyOn(t.peable.client.invoices, 'retrieve');
  await expect(
    t.runtime.receive(t.peable.event('invoice.paid', { id: 'in_forged' }), 'valid:other'),
  ).rejects.toThrow('signature');
  expect(retrieve).not.toHaveBeenCalled();
  expect(await t.deliver('product.created', { id: 'prod_1' })).toEqual({ status: 'ignored' });
  expect(await t.deliver('checkout.session.completed', { id: 'cs_unknown' })).toEqual({
    status: 'ignored',
  });
});

it('refuses events while disabled and requires a secret to enable them', async () => {
  const t = await fixture();
  expect(() => createPeablePersonalRuntime(t.peable.client, t.configuration)).toThrow(
    'verification unconfigured',
  );
  const disabled = createPeablePersonalRuntime(
    t.peable.client,
    { ...t.configuration, eventsEnabled: false },
    SECRET,
  );
  await expect(
    disabled.receive(t.peable.event('invoice.paid', { id: 'in_1' }), `valid:${SECRET}`),
  ).rejects.toThrow('events disabled');
});

it('requires a checkout return URL before purchases can be enabled', () => {
  expect(() =>
    peablePersonalRuntimeConfigurationSchema.parse({
      merchantId: 'merch_fixture',
      applicationId: 'app',
      namespace: { mode: 'live', environment: 'production' },
      offers: [{ offerId: 'one', offerVersion: 1, providerPriceId: 'price_fixture' }],
      portalReturnUrl: 'https://accounts.oxy.so/payments',
      purchasesEnabled: true,
      eventsEnabled: false,
      recoveryEnabled: false,
      recoveryIntervalMilliseconds: 60_000,
    }),
  ).toThrow('return URL');
});

it('keeps Oxy One checkout unavailable in production while standalone checkout is enabled', async () => {
  const t = await fixture();
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const runtime = createPeablePersonalRuntime(
      t.peable.client,
      {
        ...t.configuration,
        purchasesEnabled: true,
        oxyOnePurchasesEnabled: false,
        offers: [
          ...t.configuration.offers,
          {
            offerId: 'mention_plus_monthly',
            offerVersion: 1,
            providerPriceId: 'price_mention',
            kind: 'existing_product',
            amountMinorUnits: 599,
            interval: 'month',
          },
        ],
      },
      SECRET,
    );
    expect(runtime.checkoutProvider).toBeDefined();
    expect(runtime.oxyOneCheckoutProvider).toBeUndefined();
    const create = jest.spyOn(t.peable.client.checkout.sessions, 'create');
    await expect(
      startPersonalPlanCheckout(
        t.f.payer,
        {
          expectedSubjectAccountId: t.f.payer,
          offerId: t.f.offers[0].id,
          offerVersion: 1,
          idempotencyKey: randomUUID(),
        },
        { catalogue: t.catalogue, provider: runtime.oxyOneCheckoutProvider },
      ),
    ).resolves.toEqual({
      state: 'unconfigured',
      reason: 'provider_unconfigured',
    });
    expect(create).not.toHaveBeenCalled();
  } finally {
    process.env.NODE_ENV = previous;
  }
});

it('defers a failing source, continues the others and retries after the scan wraps', async () => {
  const t = await fixture({ recoveryEnabled: true });
  const directory = await mkdtemp(join(tmpdir(), 'one-recovery-'));
  directories.push(directory);
  const path = join(directory, 'runtime.json');
  await writeFile(path, JSON.stringify(t.configuration));
  const previous = { ...process.env };
  process.env.OXY_ONE_PEABLE_RUNTIME_ENABLED = 'true';
  process.env.OXY_ONE_PEABLE_RUNTIME_FILE = path;
  process.env.OXY_ONE_PEABLE_WEBHOOK_SECRET = SECRET;
  const warning = jest.spyOn(logger, 'warn').mockImplementation(() => {});
  try {
    await initializePeablePersonalRuntime({ client: t.peable.client });
    const runtime = getPeablePersonalRuntime();
    if (!runtime) throw new Error('runtime missing');
    await t.start();
    const pending = await t.intent();
    t.peable.complete(pending.providerSessionId as string, t.period);
    const first = await recoverPeablePersonalSources();
    expect(first.completed).toBeGreaterThan(0);
    expect((await t.intent()).state).toBe('fulfilled');
    jest.spyOn(t.peable.client.subscriptions, 'retrieve').mockRejectedValue(new Error('offline'));
    const second = await recoverPeablePersonalSources();
    expect(second.deferred).toBeGreaterThan(0);
    expect(warning).toHaveBeenCalledWith(
      'Peable personal source recovery deferred',
      expect.objectContaining({ sourceId: expect.any(String), reason: 'offline' }),
    );
  } finally {
    warning.mockRestore();
    process.env = previous;
  }
});

it('never fails the boot when Peable is unreachable: purchases stay off and the start retries', async () => {
  const t = await fixture({ recoveryEnabled: false });
  const directory = await mkdtemp(join(tmpdir(), 'one-start-'));
  directories.push(directory);
  const path = join(directory, 'runtime.json');
  await writeFile(path, JSON.stringify(t.configuration));
  const previous = { ...process.env };
  process.env.OXY_ONE_PEABLE_RUNTIME_ENABLED = 'true';
  process.env.OXY_ONE_PEABLE_RUNTIME_FILE = path;
  process.env.OXY_ONE_PEABLE_WEBHOOK_SECRET = SECRET;
  const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
  const retrieve = jest
    .spyOn(t.peable.client.merchants, 'retrieve')
    .mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
  try {
    await expect(
      startPeablePersonalRuntime({
        retryMilliseconds: 20,
        dependencies: { client: t.peable.client },
      }),
    ).resolves.toBeUndefined();
    expect(getPeablePersonalRuntime()).toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      'Peable personal runtime failed to start; purchases unavailable, retrying',
      expect.objectContaining({ error: 'connect ECONNREFUSED', retryMilliseconds: 20 }),
    );
    const deadline = Date.now() + 5_000;
    while (!getPeablePersonalRuntime() && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(getPeablePersonalRuntime()?.oxyOneCheckoutProvider).toBeDefined();
    expect(retrieve).toHaveBeenCalledTimes(2);
  } finally {
    error.mockRestore();
    retrieve.mockRestore();
    process.env = previous;
  }
});

it('stops a pending start retry with the runtime', async () => {
  const previous = { ...process.env };
  process.env.OXY_ONE_PEABLE_RUNTIME_ENABLED = 'true';
  process.env.OXY_ONE_PEABLE_RUNTIME_FILE = '/nonexistent/runtime.json';
  process.env.OXY_PEABLE_BILLING_AWS_PROFILE = 'reviewed-billing';
  const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
  try {
    await startPeablePersonalRuntime({ retryMilliseconds: 20 });
    expect(error).toHaveBeenCalledTimes(1);
    await stopPeablePersonalRuntime();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(error).toHaveBeenCalledTimes(1);
    expect(getPeablePersonalRuntime()).toBeUndefined();
  } finally {
    error.mockRestore();
    process.env = previous;
  }
});

it('keeps a production process without configuration closed and starts no recovery', async () => {
  const previous = { ...process.env };
  process.env.NODE_ENV = 'production';
  delete process.env.OXY_ONE_PEABLE_RUNTIME_ENABLED;
  try {
    await initializePeablePersonalRuntime();
    expect(getPeablePersonalRuntime()).toBeUndefined();
    expect(await recoverPeablePersonalSources()).toEqual({
      scanned: 0,
      completed: 0,
      deferred: 0,
      batchDeferred: false,
    });
  } finally {
    process.env = previous;
  }
});

it('does not construct billing authority while disabled, even with stale configuration', async () => {
  const previous = { ...process.env };
  try {
    process.env.OXY_ONE_PEABLE_RUNTIME_ENABLED = 'false';
    process.env.OXY_ONE_PEABLE_PUBLIC_KEY = 'retired';
    delete process.env.OXY_PEABLE_BILLING_AWS_PROFILE;
    await expect(initializePeablePersonalRuntime()).resolves.toBeUndefined();
    expect(getPeablePersonalRuntime()).toBeUndefined();
  } finally {
    process.env = previous;
  }
});

it('requires a dedicated profile before reading configuration or resolving ambient credentials', async () => {
  const previous = { ...process.env };
  try {
    process.env.OXY_ONE_PEABLE_RUNTIME_ENABLED = 'true';
    process.env.OXY_ONE_PEABLE_RUNTIME_FILE = '/nonexistent/billing-config.json';
    delete process.env.OXY_PEABLE_BILLING_AWS_PROFILE;
    delete process.env.OXY_ONE_PEABLE_PUBLIC_KEY;
    delete process.env.OXY_ONE_PEABLE_SECRET;
    await expect(initializePeablePersonalRuntime()).rejects.toThrow(
      'OXY_PEABLE_BILLING_AWS_PROFILE',
    );
    expect(getPeablePersonalRuntime()).toBeUndefined();
  } finally {
    process.env = previous;
  }
});
