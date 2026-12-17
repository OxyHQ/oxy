import { randomUUID } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import express from 'express';
import request from 'supertest';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { mentionBoostCheckoutIntents, mentionBoostWithdrawals, users } from '../../db/schema';
import {
  beginAccountClosure,
  describeAccountFinancialHolds,
} from '../accountFinancialHolds.service';
import { nativePeable } from '../__fixtures__/nativePeable';
import { createPeablePersonalRuntime } from '../peablePersonalRuntime.service';
import { mentionBoostCheckoutRequestSchema } from '../../schemas/mentionBoost.schemas';
import { sendMentionBoostWithdrawalAcknowledgement } from '../mentionBoostWithdrawal.mail';

jest.mock('../mentionBoostWithdrawal.mail', () => ({
  sendMentionBoostWithdrawalAcknowledgement: jest.fn().mockResolvedValue(undefined),
}));

const originalEnabled = process.env.BILLING_MENTION_BOOST_CHECKOUT_ENABLED;
const originalTerms = process.env.BILLING_MENTION_BOOST_TERMS_VERSION;
const termsVersion = 'boost-fixture-v1';
beforeAll(connectPostgres);
afterAll(closePostgres);
beforeEach(() => {
  process.env.BILLING_MENTION_BOOST_CHECKOUT_ENABLED = 'true';
  process.env.BILLING_MENTION_BOOST_TERMS_VERSION = termsVersion;
  jest.clearAllMocks();
});
afterEach(() => {
  if (originalEnabled === undefined) delete process.env.BILLING_MENTION_BOOST_CHECKOUT_ENABLED;
  else process.env.BILLING_MENTION_BOOST_CHECKOUT_ENABLED = originalEnabled;
  if (originalTerms === undefined) delete process.env.BILLING_MENTION_BOOST_TERMS_VERSION;
  else process.env.BILLING_MENTION_BOOST_TERMS_VERSION = originalTerms;
});

async function fixture() {
  const [payer] = await getDb()
    .insert(users)
    .values({ email: `test-${randomUUID()}@example.test` })
    .returning();
  const [other] = await getDb().insert(users).values({}).returning();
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
      mentionBoost: {
        returnUrl: 'https://mention.earth/',
        minAmountMinorUnits: 500,
        maxAmountMinorUnits: 50_000,
        taxCode: 'txcd_10103000',
        faircoinWithdrawalsApproved: true,
      },
    },
    'whsec_fixture',
    { clock },
  );
  const input = mentionBoostCheckoutRequestSchema.parse({
    postId: 'test-post',
    amount: 10.99,
    currency: 'EUR',
    political: false,
    idempotencyKey: randomUUID(),
    review: { immediateStart: true, currency: 'EUR', amountMinorUnits: 1099, termsVersion },
  });
  const start = () => runtime.mentionBoost.start(payer.id, input);
  const status = () => runtime.mentionBoost.status(payer.id, input.idempotencyKey);
  const onlySession = () => {
    expect(peable.raw.sessions.size).toBe(1);
    const [sessionId] = peable.raw.sessions.keys();
    return sessionId;
  };
  return { payer, other, peable, runtime, time, input, start, status, onlySession };
}

test('all Boost billing routes require a workload bearer', async () => {
  const { default: billing } = await import('../../routes/billing');
  const app = express().use('/billing', billing);
  for (const response of await Promise.all([
    request(app).get('/billing/mention-boost/checkout'),
    request(app).post('/billing/mention-boost/checkout'),
    request(app).get('/billing/mention-boost/checkout/example-operation'),
    request(app).post('/billing/mention-boost/withdrawals'),
  ])) {
    expect(response.status).toBe(401);
  }
});

test('requires a current affirmative tax-inclusive review and stays default-off', async () => {
  const f = await fixture();
  expect(f.runtime.mentionBoost.information()).toEqual({
    termsVersion,
    currency: 'EUR',
    minAmountMinorUnits: 500,
    maxAmountMinorUnits: 50_000,
  });
  expect(mentionBoostCheckoutRequestSchema.safeParse({ ...f.input, political: true }).success).toBe(
    false,
  );
  expect(mentionBoostCheckoutRequestSchema.safeParse({ ...f.input, amount: 10.991 }).success).toBe(
    false,
  );
  expect(
    mentionBoostCheckoutRequestSchema.safeParse({
      ...f.input,
      review: { ...f.input.review, immediateStart: false },
    }).success,
  ).toBe(false);
  await expect(
    f.runtime.mentionBoost.start(f.payer.id, {
      ...f.input,
      review: { ...f.input.review, termsVersion: 'stale' },
    }),
  ).rejects.toMatchObject({ statusCode: 409, code: 'CHECKOUT_REVIEW_CHANGED' });
  delete process.env.BILLING_MENTION_BOOST_CHECKOUT_ENABLED;
  expect(() => f.runtime.mentionBoost.information()).toThrow('Boost checkout unavailable');
  await expect(f.start()).rejects.toMatchObject({ statusCode: 503 });
  expect(f.peable.raw.sessions.size).toBe(0);
});

test('creates one inclusive order, fences account closure, and fulfills only a provider-paid session', async () => {
  const f = await fixture();
  const create = jest.spyOn(f.peable.client.checkout.sessions, 'create');
  const [started, replay] = await Promise.all([f.start(), f.start()]);
  const sessionId = f.onlySession();
  expect(replay).toEqual(started);
  expect(started).toMatchObject({
    state: 'pending',
    accountId: f.payer.id,
    amount: 10.99,
    checkoutUrl: expect.stringContaining(sessionId),
  });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: 'payment',
      automatic_tax: { enabled: true },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'EUR',
            unit_amount: '1099',
            tax_behavior: 'inclusive',
            product_data: { name: 'Mention Boost top-up', tax_code: 'txcd_10103000' },
          },
        },
      ],
    }),
    { idempotencyKey: `mention-boost-checkout:${started.intentId}` },
  );
  const [intent] = await getDb()
    .select()
    .from(mentionBoostCheckoutIntents)
    .where(eq(mentionBoostCheckoutIntents.id, started.intentId));
  expect(intent.immediateStartTermsVersion).toBe(termsVersion);
  expect(intent.immediateStartAcceptedAt).toEqual(f.time.now);
  await expect(beginAccountClosure(f.payer.id)).rejects.toMatchObject({ statusCode: 409 });
  await expect(
    f.runtime.mentionBoost.start(f.payer.id, { ...f.input, postId: 'other-post' }),
  ).rejects.toMatchObject({ statusCode: 409 });
  await expect(
    f.runtime.mentionBoost.status(f.other.id, f.input.idempotencyKey),
  ).rejects.toMatchObject({ statusCode: 404 });
  const event = f.peable.event('checkout.session.completed', {
    id: sessionId,
    client_reference_id: `mention_boost_${started.intentId}`,
    payment_status: 'paid',
  });
  await expect(f.runtime.receive(event, 'bad-signature')).rejects.toThrow(
    'Invalid Peable signature',
  );
  f.peable.completePayment(sessionId, 'faircoin', false);
  await f.runtime.receive(event, 'valid:whsec_fixture');
  expect(await f.status()).toMatchObject({ state: 'pending' });
  delete process.env.BILLING_MENTION_BOOST_CHECKOUT_ENABLED;
  f.peable.completePayment(sessionId, 'faircoin');
  await f.runtime.receive(
    f.peable.event('checkout.session.async_payment_succeeded', {
      id: sessionId,
      client_reference_id: `mention_boost_${started.intentId}`,
    }),
    'valid:whsec_fixture',
  );
  expect(await f.status()).toEqual({
    state: 'fulfilled',
    intentId: started.intentId,
    operationKey: f.input.idempotencyKey,
    accountId: f.payer.id,
    postId: f.input.postId,
    amount: 10.99,
    currency: 'EUR',
    paidAt: f.time.now.toISOString(),
    withdrawalDeadline: new Date(f.time.now.getTime() + 14 * 86_400_000).toISOString(),
  });
});

test('adopts a paid order after a lost response and rejects altered provider totals', async () => {
  const f = await fixture();
  const retrieve = jest
    .spyOn(f.peable.client.checkout.sessions, 'retrieve')
    .mockRejectedValueOnce(new Error('response lost'));
  await expect(f.start()).rejects.toThrow('response lost');
  const sessionId = f.onlySession();
  const session = f.peable.raw.sessions.get(sessionId);
  if (!session) throw new Error('Expected Peable order');
  f.peable.completePayment(sessionId);
  session.amount_total = '100';
  await expect(f.status()).rejects.toThrow('session binding differs');
  session.amount_total = '1099';
  f.time.now = new Date(f.time.now.getTime() + 25 * 3_600_000);
  expect(await f.status()).toMatchObject({ state: 'fulfilled' });
  expect(retrieve).toHaveBeenCalled();
  f.onlySession();
});

test.each(['card', 'faircoin'] as const)(
  'records the undelivered portion, queues email and routes %s withdrawal',
  async (rail) => {
    const f = await fixture();
    await f.start();
    f.peable.completePayment(f.onlySession(), rail);
    await f.status();
    const request = {
      operationKey: f.input.idempotencyKey,
      withdrawalId: randomUUID(),
      undeliveredAmountMicros: 6_005_000,
      requestedAt: f.time.now.toISOString(),
    };
    const withdraw = () => f.runtime.mentionBoostWithdrawals.request(f.payer.id, request);
    const receipt = await withdraw();
    expect(receipt).toMatchObject({ state: 'pending', refundAmountMinorUnits: 601 });
    expect(await withdraw()).toEqual(receipt);
    expect((await describeAccountFinancialHolds(f.payer.id)).pendingCheckoutIntentIds).toHaveLength(
      1,
    );
    await expect(
      f.runtime.mentionBoostWithdrawals.request(f.payer.id, {
        ...request,
        undeliveredAmountMicros: 1,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    await f.runtime.mentionBoostWithdrawals.recover();
    await f.runtime.mentionBoostWithdrawals.recover();
    expect(await withdraw()).toMatchObject({
      state: rail === 'card' ? 'refunded' : 'manual_review',
    });
    expect(f.peable.raw.refunds.size).toBe(rail === 'card' ? 1 : 0);
    expect(sendMentionBoostWithdrawalAcknowledgement).toHaveBeenCalledTimes(1);
    const [row] = await getDb()
      .select()
      .from(mentionBoostWithdrawals)
      .where(eq(mentionBoostWithdrawals.withdrawalId, request.withdrawalId));
    expect(row.acknowledgedAt).toEqual(f.time.now);
  },
);
