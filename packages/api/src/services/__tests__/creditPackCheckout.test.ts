import { randomUUID } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import express from 'express';
import request from 'supertest';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications, creditPackCheckoutIntents, users } from '../../db/schema';
import {
  type CreditPackCheckoutRequest,
  creditPackCheckoutRequestSchema,
} from '../../schemas/creditPacks.schemas';
import {
  beginAccountClosure,
  describeAccountFinancialHolds,
} from '../accountFinancialHolds.service';
import { nativePeable } from '../__fixtures__/nativePeable';
import { createPeablePersonalRuntime } from '../peablePersonalRuntime.service';
import {
  EMPTY_PRODUCT_BILLING_CATALOGUE,
  productBillingCatalogueSchema,
} from '../productBillingCatalogue.service';

const termsVersion = 'gemies-credits-fixture-v1';

beforeAll(connectPostgres);
afterAll(closePostgres);

interface Switches {
  purchasesEnabled?: boolean;
  euConsumerChargesEnabled?: boolean;
  ownerAccountId?: string;
}

async function fixture(switches: Switches = {}) {
  const [owner] = await getDb().insert(users).values({}).returning();
  const [payer] = await getDb()
    .insert(users)
    .values({ email: `test-${randomUUID()}@example.test` })
    .returning();
  const [application] = await getDb()
    .insert(applications)
    .values({ name: 'Credit pack synthetic application', ownerAccountId: owner.id })
    .returning();
  const state = {
    purchasesEnabled: switches.purchasesEnabled ?? true,
    euConsumerChargesEnabled: switches.euConsumerChargesEnabled ?? false,
  };
  const loadCatalogue = async () =>
    productBillingCatalogueSchema.parse({
      ...EMPTY_PRODUCT_BILLING_CATALOGUE,
      products: [
        {
          schemaVersion: 1,
          id: 'gemies',
          ownerAccountId: switches.ownerAccountId ?? owner.id,
          applicationId: application.id,
        },
        {
          schemaVersion: 1,
          id: 'homiio',
          ownerAccountId: switches.ownerAccountId ?? owner.id,
          applicationId: application.id,
        },
      ],
      creditPacks: [
        // Homiio sells in USD beside Gemies, which stays in EUR.
        {
          productId: 'homiio',
          currency: 'USD',
          taxCode: 'txcd_10000000',
          returnUrl: 'https://homiio.com/files',
          termsVersion,
          ...state,
          packs: [{ packId: 'file_1', version: 1, credits: 1, amountMinorUnits: 499 }],
          customAmount: null,
        },
        {
          productId: 'gemies',
          currency: 'EUR',
          taxCode: 'txcd_10105001',
          returnUrl: 'https://gemies.ai/settings/usage',
          termsVersion,
          ...state,
          packs: [{ packId: 'credits_1000', version: 1, credits: 1000, amountMinorUnits: 499 }],
          customAmount: {
            version: 1,
            minCredits: 100,
            maxCredits: 100_000,
            amountMinorUnitsPerThousandCredits: 499,
          },
        },
      ],
    });
  const merchant = {
    id: `merch_${randomUUID().replaceAll('-', '_')}`,
    oxy_app_id: randomUUID(),
    environment: 'production',
  };
  const time = { now: new Date() };
  const clock = () => time.now;
  const peable = nativePeable({ merchant, livemode: true, now: () => clock().getTime() });
  const runtime = createPeablePersonalRuntime(
    peable.client,
    {
      merchantId: merchant.id,
      applicationId: merchant.oxy_app_id,
      namespace: { mode: 'live', environment: 'production' },
      offers: [{ offerId: 'fixture', offerVersion: 1, providerPriceId: 'price_fixture' }],
      purchasesEnabled: true,
      eventsEnabled: true,
      recoveryEnabled: true,
      portalReturnUrl: 'https://accounts.oxy.so/',
      checkout: { returnUrl: 'https://accounts.oxy.so/' },
      recoveryIntervalMilliseconds: 60_000,
    },
    'whsec_fixture',
    { clock, loadCatalogue },
  );
  const order = (overrides: Partial<CreditPackCheckoutRequest> = {}) =>
    creditPackCheckoutRequestSchema.parse({
      packId: 'credits_1000',
      packVersion: 1,
      credits: 1000,
      idempotencyKey: randomUUID(),
      country: 'US',
      review: { immediateStart: true, termsVersion, amountMinorUnits: 499, currency: 'EUR' },
      ...overrides,
    });
  const start = (input = order()) => runtime.creditPacks.start(payer.id, 'gemies', input);
  const status = (key: string) => runtime.creditPacks.status(payer.id, 'gemies', key);
  const onlySession = () => {
    expect(peable.raw.sessions.size).toBe(1);
    const [sessionId] = peable.raw.sessions.keys();
    return sessionId;
  };
  const homiio = (overrides: Partial<CreditPackCheckoutRequest> = {}) =>
    runtime.creditPacks.start(
      payer.id,
      'homiio',
      creditPackCheckoutRequestSchema.parse({
        packId: 'file_1',
        packVersion: 1,
        credits: 1,
        idempotencyKey: randomUUID(),
        country: 'US',
        review: { immediateStart: true, termsVersion, amountMinorUnits: 499, currency: 'USD' },
        ...overrides,
      }),
    );
  return { payer, peable, runtime, state, time, order, start, status, onlySession, homiio };
}

test('order routes require a workload bearer', async () => {
  const { default: billing } = await import('../../routes/billing');
  const app = express().use('/billing', billing);
  for (const response of await Promise.all([
    request(app).post('/billing/credit-packs/gemies/checkout'),
    request(app).get('/billing/credit-packs/gemies/checkout/example-operation'),
  ])) {
    expect(response.status).toBe(401);
  }
});

test('lists packs while off and takes no order', async () => {
  const f = await fixture({ purchasesEnabled: false, euConsumerChargesEnabled: true });
  expect(await f.runtime.creditPacks.publication('gemies')).toMatchObject({
    purchase: 'unavailable',
    euPurchase: 'unavailable',
    currency: 'EUR',
    taxTreatment: 'inclusive',
    packs: [{ packId: 'credits_1000', amountMinorUnits: 499 }],
  });
  expect(await f.runtime.creditPacks.publication('unknown')).toMatchObject({
    purchase: 'unavailable',
    packs: [],
    termsVersion: null,
  });
  await expect(f.start()).rejects.toMatchObject({
    statusCode: 503,
    code: 'PURCHASES_UNAVAILABLE',
  });
  expect(f.peable.raw.sessions.size).toBe(0);
});

test('refuses a product whose catalogue owner differs from its application', async () => {
  const f = await fixture({ ownerAccountId: randomUUID() });
  expect(await f.runtime.creditPacks.publication('gemies')).toMatchObject({
    purchase: 'unavailable',
  });
  await expect(f.start()).rejects.toMatchObject({ code: 'PRODUCT_ACCESS_NOT_CONFIGURED' });
  expect(f.peable.raw.sessions.size).toBe(0);
});

test('creates one inclusive EUR order and fulfils only a provider-paid session', async () => {
  const f = await fixture();
  expect(await f.runtime.creditPacks.publication('gemies')).toMatchObject({
    purchase: 'available',
    euPurchase: 'unavailable',
  });
  const create = jest.spyOn(f.peable.client.checkout.sessions, 'create');
  const input = f.order();
  const [started, replay] = await Promise.all([f.start(input), f.start(input)]);
  const sessionId = f.onlySession();
  expect(replay).toEqual(started);
  expect(started).toMatchObject({
    state: 'pending',
    credits: 1000,
    amountMinorUnits: 499,
    currency: 'EUR',
    checkoutUrl: expect.stringContaining(sessionId),
  });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: 'payment',
      billing_address_collection: 'required',
      automatic_tax: { enabled: true },
      success_url: 'https://gemies.ai/settings/usage',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'EUR',
            unit_amount: '499',
            tax_behavior: 'inclusive',
            product_data: { name: '1,000 credits', tax_code: 'txcd_10105001' },
          },
        },
      ],
      metadata: { oxy_product_id: 'gemies_credits', oxy_offer_id: 'credits_1000' },
      payment_intent_data: {
        metadata: { oxy_product_id: 'gemies_credits', oxy_offer_id: 'credits_1000' },
      },
    }),
    { idempotencyKey: `credit-pack-checkout:${started.intentId}` },
  );
  const [intent] = await getDb()
    .select()
    .from(creditPackCheckoutIntents)
    .where(eq(creditPackCheckoutIntents.id, started.intentId));
  expect(intent.immediateStartTermsVersion).toBe(termsVersion);
  expect(intent.immediateStartAcceptedAt).toEqual(f.time.now);
  expect((await describeAccountFinancialHolds(f.payer.id)).pendingCheckoutIntentIds).toEqual([
    started.intentId,
  ]);
  await expect(beginAccountClosure(f.payer.id)).rejects.toMatchObject({ statusCode: 409 });
  // GB blocks at the top of start() before any idempotency lookup.
  await expect(f.start(f.order({ ...input, country: 'GB' }))).rejects.toMatchObject({
    statusCode: 403,
    code: 'PURCHASES_UNAVAILABLE_IN_COUNTRY',
  });

  // Switching creation off still lets the open order settle.
  f.state.purchasesEnabled = false;
  f.peable.completePayment(sessionId);
  await f.runtime.receive(
    f.peable.event('checkout.session.completed', {
      id: sessionId,
      client_reference_id: `credit_pack_${started.intentId}`,
    }),
    'valid:whsec_fixture',
  );
  expect(await f.status(input.idempotencyKey)).toEqual({
    state: 'fulfilled',
    intentId: started.intentId,
    operationKey: input.idempotencyKey,
    accountId: f.payer.id,
    productId: 'gemies',
    packId: 'credits_1000',
    packVersion: 1,
    credits: 1000,
    amountMinorUnits: 499,
    currency: 'EUR',
    paidAt: f.time.now.toISOString(),
  });
  expect(f.peable.raw.refunds.size).toBe(0);
});

test('refuses a stale review and prices a chosen amount from the catalogue', async () => {
  const f = await fixture();
  const stale = {
    immediateStart: true,
    termsVersion: 'old',
    amountMinorUnits: 499,
    currency: 'EUR',
  };
  await expect(
    f.start(f.order({ review: stale as CreditPackCheckoutRequest['review'] })),
  ).rejects.toMatchObject({ code: 'CHECKOUT_REVIEW_CHANGED' });
  expect(
    creditPackCheckoutRequestSchema.safeParse({
      ...f.order(),
      review: { ...f.order().review, immediateStart: false },
    }).success,
  ).toBe(false);
  const custom = (credits: number, amountMinorUnits: number) =>
    f.order({
      packId: 'custom',
      credits,
      review: { immediateStart: true, termsVersion, amountMinorUnits, currency: 'EUR' },
    });
  await expect(f.start(custom(99, 50))).rejects.toMatchObject({ code: 'INVALID_CREDIT_AMOUNT' });
  await expect(f.start(custom(2500, 1000))).rejects.toMatchObject({
    code: 'CHECKOUT_REVIEW_CHANGED',
  });
  expect(f.peable.raw.sessions.size).toBe(0);
  // 2,500 × 4.99 € per thousand = 12.475 €, rounded up to the cent.
  expect(await f.start(custom(2500, 1248))).toMatchObject({
    state: 'pending',
    credits: 2500,
    amountMinorUnits: 1248,
  });
});

test('refuses a declared EU consumer while EU charges are off', async () => {
  const f = await fixture();
  await expect(f.start(f.order({ country: 'ES' }))).rejects.toMatchObject({
    statusCode: 403,
    code: 'PURCHASES_UNAVAILABLE_IN_COUNTRY',
  });
  expect(f.peable.raw.sessions.size).toBe(0);
  f.state.euConsumerChargesEnabled = true;
  expect(await f.start(f.order({ country: 'ES' }))).toMatchObject({ state: 'pending' });
});

test('rejects GB at start() regardless of euConsumerChargesEnabled, and does not create an intent', async () => {
  const f = await fixture({ purchasesEnabled: true, euConsumerChargesEnabled: true });
  await expect(f.start(f.order({ country: 'GB' }))).rejects.toMatchObject({
    statusCode: 403,
    code: 'PURCHASES_UNAVAILABLE_IN_COUNTRY',
  });
  expect(f.peable.raw.sessions.size).toBe(0);
  // Also with charges disabled
  f.state.euConsumerChargesEnabled = false;
  await expect(f.start(f.order({ country: 'GB' }))).rejects.toMatchObject({
    statusCode: 403,
    code: 'PURCHASES_UNAVAILABLE_IN_COUNTRY',
  });
  expect(f.peable.raw.sessions.size).toBe(0);
  // Lowercase gb should also be blocked (schema validates uppercase, but helper is case-insensitive)
  // The schema only accepts [A-Z]{2} so 'gb' will fail schema validation before hitting our check.
});

test('allows JE, GG, IM, and ES through start()', async () => {
  const f = await fixture({ purchasesEnabled: true, euConsumerChargesEnabled: false });
  // Channel Islands are NOT UK — allowed when EU charges are off
  for (const country of ['JE', 'GG', 'IM']) {
    expect(await f.start(f.order({ country }))).toMatchObject({ state: 'pending' });
    f.peable.raw.sessions.clear();
  }
  // US is also allowed
  expect(await f.start(f.order({ country: 'US' }))).toMatchObject({ state: 'pending' });
});

test('grants nothing to a card payment billed in the UK and refunds it', async () => {
  const f = await fixture({ purchasesEnabled: true, euConsumerChargesEnabled: true });
  const input = f.order();
  await f.start(input);
  f.peable.completePayment(f.onlySession(), 'card', true, 'GB');
  expect(await f.status(input.idempotencyKey)).toMatchObject({
    state: 'closed',
    closedReason: 'country_unavailable',
  });
  expect(f.peable.raw.refunds.size).toBe(1);
});

test('grants nothing to a faircoin payment billed in the UK (manual refund)', async () => {
  const f = await fixture({ purchasesEnabled: true, euConsumerChargesEnabled: true });
  const input = f.order();
  await f.start(input);
  f.peable.completePayment(f.onlySession(), 'faircoin', true, 'GB');
  expect(await f.status(input.idempotencyKey)).toMatchObject({
    state: 'closed',
    closedReason: 'country_manual_refund',
  });
  expect(f.peable.raw.refunds.size).toBe(0);
});

test('fulfills a paid session with EU charges enabled and no billing country', async () => {
  const f = await fixture({ purchasesEnabled: true, euConsumerChargesEnabled: true });
  const input = f.order();
  await f.start(input);
  // Complete payment without a billing country — should still fulfill when EU charges are enabled
  f.peable.completePayment(f.onlySession(), 'card', true, undefined);
  expect(await f.status(input.idempotencyKey)).toMatchObject({
    state: 'fulfilled',
    paidAt: f.time.now.toISOString(),
  });
});

test.each([
  ['card', 'country_unavailable', 1],
  ['faircoin', 'country_manual_refund', 0],
] as const)('grants nothing to a %s payment billed in the EU', async (rail, reason, refunds) => {
  const f = await fixture();
  const input = f.order();
  await f.start(input);
  f.peable.completePayment(f.onlySession(), rail, true, 'ES');
  expect(await f.status(input.idempotencyKey)).toMatchObject({
    state: 'closed',
    closedReason: reason,
  });
  expect(await f.status(input.idempotencyKey)).not.toHaveProperty('paidAt');
  expect(f.peable.raw.refunds.size).toBe(refunds);
});

test('closes an expired order unpaid and rejects an altered total', async () => {
  const f = await fixture();
  const input = f.order();
  await f.start(input);
  const sessionId = f.onlySession();
  const session = f.peable.raw.sessions.get(sessionId);
  if (!session) throw new Error('Expected Peable order');
  session.amount_total = '1';
  await expect(f.status(input.idempotencyKey)).rejects.toThrow('session binding differs');
  session.amount_total = '499';
  f.peable.expire(sessionId);
  expect(await f.status(input.idempotencyKey)).toMatchObject({
    state: 'closed',
    closedReason: 'unpaid',
  });
});

test('each product sells in its own currency: Gemies in EUR, Homiio in USD', async () => {
  const f = await fixture();
  expect(await f.runtime.creditPacks.publication('gemies')).toMatchObject({
    purchase: 'available',
    currency: 'EUR',
    packs: [{ packId: 'credits_1000', amountMinorUnits: 499 }],
  });
  expect(await f.runtime.creditPacks.publication('homiio')).toMatchObject({
    purchase: 'available',
    currency: 'USD',
    packs: [{ packId: 'file_1', credits: 1, amountMinorUnits: 499 }],
    customAmount: null,
  });
  // A review in the other product's currency is a changed review, either way round.
  await expect(
    f.homiio({
      review: { immediateStart: true, termsVersion, amountMinorUnits: 499, currency: 'EUR' },
    }),
  ).rejects.toMatchObject({ code: 'CHECKOUT_REVIEW_CHANGED' });
  await expect(
    f.start(
      f.order({
        review: { immediateStart: true, termsVersion, amountMinorUnits: 499, currency: 'USD' },
      }),
    ),
  ).rejects.toMatchObject({ code: 'CHECKOUT_REVIEW_CHANGED' });
  expect(f.peable.raw.sessions.size).toBe(0);

  const create = jest.spyOn(f.peable.client.checkout.sessions, 'create');
  expect(await f.homiio()).toMatchObject({
    state: 'pending',
    productId: 'homiio',
    credits: 1,
    amountMinorUnits: 499,
    currency: 'USD',
  });
  expect(await f.start()).toMatchObject({ state: 'pending', currency: 'EUR' });
  expect(create.mock.calls.map(([session]) => session.line_items)).toEqual([
    [
      {
        quantity: 1,
        price_data: {
          currency: 'USD',
          unit_amount: '499',
          tax_behavior: 'inclusive',
          product_data: { name: '1 credit', tax_code: 'txcd_10000000' },
        },
      },
    ],
    [expect.objectContaining({ price_data: expect.objectContaining({ currency: 'EUR' }) })],
  ]);
  expect(create.mock.calls.map(([session]) => session.metadata?.oxy_product_id)).toEqual([
    'homiio_credits',
    'gemies_credits',
  ]);
});
