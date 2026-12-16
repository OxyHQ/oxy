import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from '@oxy.so/db/drizzle';
import { STANDALONE_PLUS_PRODUCTS } from '@oxy.so/contracts';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { createTestDatabase, dropTestDatabase } from '../../db/testDatabase';
import {
  accessSubscriptionSources,
  applications,
  mentionPlusWithdrawals,
  personalPlanCheckoutIntents,
  users,
} from '../../db/schema';
import { sendSystem } from '../accountEmail.mail';
import { nativePeable } from '../__fixtures__/nativePeable';
import { accessAccount } from '../__fixtures__/productAccessFixtures';
import { mentionPlusFirstRenewal } from '../mentionPlusCheckoutPolicy';
import {
  listMentionPlusWithdrawals,
  requestMentionPlusWithdrawal,
} from '../mentionPlusWithdrawal.service';
import { createPeablePersonalRuntime } from '../peablePersonalRuntime.service';
import { startProductPlanCheckout } from '../personalPlanCheckout.service';
import { registerProductAccessConfiguration } from '../productAccessPersistence.service';
import {
  EMPTY_PRODUCT_BILLING_CATALOGUE,
  productBillingCatalogueSchema,
} from '../productBillingCatalogue.service';

jest.mock('../accountEmail.mail', () => ({
  ...jest.requireActual('../accountEmail.mail'),
  sendSystem: jest.fn().mockResolvedValue(undefined),
}));

const prior = process.env;
let sandbox: string;
let temporary: string;
beforeAll(async () => {
  sandbox = await createTestDatabase({ assignEnv: false, billingSandboxNamespace: 'test:test' });
  temporary = await mkdtemp(join(tmpdir(), 'mention-plus-withdrawal-'));
  process.env = {
    ...prior,
    DATABASE_URL: sandbox,
    STRIPE_SECRET_KEY: ['sk', 'test', 'offline_fixture'].join('_'),
    BILLING_PROCESSOR_ENVIRONMENT: 'test',
    BILLING_MENTION_PLUS_CHECKOUT_ENABLED: 'true',
    BILLING_MENTION_PLUS_WITHDRAWAL_ENABLED: 'true',
    BILLING_MENTION_PLUS_TERMS_VERSION: 'integration-fixture',
  };
  await connectPostgres();
}, 70_000);
afterAll(async () => {
  await closePostgres();
  process.env = prior;
  if (sandbox) await dropTestDatabase(sandbox);
  if (temporary) await rm(temporary, { recursive: true, force: true });
}, 20_000);

/** One standalone Plus catalogue, merchant and runtime (Mention's unless named), shared by every purchase below. */
async function plusFixture(productId: 'mention' | 'allo' = 'mention') {
  const plus = STANDALONE_PLUS_PRODUCTS[productId];
  const other = await accessAccount();
  const db = getDb();
  const [app] = await db
    .insert(applications)
    .values({ name: `${plus.displayName} fixture`, ownerAccountId: other })
    .returning();
  const merchant = {
    id: productId === 'mention' ? 'merch_plus_fixture' : `merch_${productId}_plus_fixture`,
    oxy_app_id: app.id,
    environment: 'test',
  };
  const namespace = { mode: 'test', environment: 'test' } as const;
  const peable = nativePeable({ merchant, livemode: false });
  const price = peable.price({ unitAmount: 599, interval: 'month' });
  const offerId = plus.offers.month.offerId;
  const catalogue = productBillingCatalogueSchema.parse({
    ...EMPTY_PRODUCT_BILLING_CATALOGUE,
    products: [{ schemaVersion: 1, id: productId, ownerAccountId: other, applicationId: app.id }],
    offers: [
      {
        schemaVersion: 1,
        id: offerId,
        version: 1,
        kind: 'individual',
        benefits: [{ kind: 'capability', productId, key: 'plus' }],
      },
    ],
    productPlans: [
      {
        productId,
        offerId,
        offerVersion: 1,
        displayName: plus.displayName,
        price: {
          currency: 'USD',
          amountMinorUnits: 599,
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
        ...namespace,
        offerId,
        offerVersion: 1,
        validFrom: '2026-01-01T00:00:00.000Z',
        validUntil: null,
        currency: 'usd',
        amountMinorUnits: 599,
        offerKind: 'individual',
        kind: 'existing_product',
      },
    ],
  });
  const cataloguePath = join(temporary, `${productId}-catalogue.json`);
  await writeFile(cataloguePath, JSON.stringify(catalogue));
  process.env.BILLING_PRODUCT_CATALOGUE_FILE = cataloguePath;
  await registerProductAccessConfiguration(catalogue);
  const runtime = createPeablePersonalRuntime(peable.client, {
    merchantId: merchant.id,
    applicationId: app.id,
    namespace,
    offers: [
      {
        offerId,
        offerVersion: 1,
        providerPriceId: price.id,
        kind: 'existing_product',
        amountMinorUnits: 599,
        interval: 'month',
      },
    ],
    portalReturnUrl: 'https://accounts.example.test/',
    checkout: { returnUrl: 'https://accounts.example.test/' },
    purchasesEnabled: true,
    recoveryEnabled: true,
    eventsEnabled: false,
    recoveryIntervalMilliseconds: 60_000,
  });
  return { other, db, peable, runtime, catalogue, offerId };
}
let sharedFixture: ReturnType<typeof plusFixture> | undefined;
const fixture = () => (sharedFixture ??= plusFixture());

it('stores consent with the reserved price and cancels, refunds and acknowledges one owned withdrawal', async () => {
  const { other, db, peable, runtime, catalogue, offerId } = await fixture();
  const payer = await accessAccount();
  const email = 'payer@example.test';
  await db.update(users).set({ email }).where(eq(users.id, payer));
  const now = new Date();
  const request = {
    expectedSubjectAccountId: payer,
    productId: 'mention',
    offerId,
    offerVersion: 1,
    idempotencyKey: randomUUID(),
  };
  const dependencies = { catalogue, provider: runtime.checkoutProvider, now };
  expect(await startProductPlanCheckout(payer, request, dependencies)).toMatchObject({
    state: 'unconfigured',
  });
  const review = {
    immediateStart: true as const,
    termsVersion: 'integration-fixture',
    renewalDate: mentionPlusFirstRenewal(now, 'month'),
    amountMinorUnits: 599,
    currency: 'USD',
  };
  await expect(
    startProductPlanCheckout(payer, request, {
      ...dependencies,
      plusReview: { ...review, amountMinorUnits: 1 },
    }),
  ).rejects.toThrow('Review the current');
  expect(
    await startProductPlanCheckout(payer, request, { ...dependencies, plusReview: review }),
  ).toMatchObject({ state: 'pending' });
  const [intent] = await db
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.subjectAccountId, payer));
  expect(intent).toMatchObject({
    immediateStartAcceptedAt: now,
    immediateStartTermsVersion: review.termsVersion,
    amountMinorUnits: 599,
    currency: 'usd',
  });
  if (!intent.providerSessionId) throw new Error('Checkout session missing');

  const day = 86_400;
  const start = Math.floor(now.getTime() / 1000) - 3 * day;
  const { subscription, invoice } = peable.complete(intent.providerSessionId, {
    start,
    end: start + 30 * day,
  });
  await runtime.recoverCheckout(intent.id);
  const [fulfilled] = await db
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.id, intent.id));
  const sourceId = fulfilled.fulfilledSourceId;
  if (!sourceId) throw new Error('Fulfilled source missing');
  expect(await listMentionPlusWithdrawals(payer, now)).toEqual([{ sourceId, requestedAt: null }]);
  await expect(requestMentionPlusWithdrawal(other, sourceId, now)).rejects.toThrow(
    'Withdrawal unavailable',
  );
  await expect(
    requestMentionPlusWithdrawal(payer, sourceId, new Date((start + 14 * day) * 1000)),
  ).rejects.toThrow('Withdrawal unavailable');

  const cancel = jest.fn(async () => {
    const row = peable.raw.subscriptions.get(String(subscription.id));
    if (!row) throw new Error('Subscription missing');
    row.status = 'canceled';
    return row;
  });
  const createRefund = jest.fn(async ({ amount, external_ref, payment_intent }) => {
    peable.refund(String(invoice.id), amount);
    return {
      id: 're_plus_fixture',
      amount,
      external_ref,
      payment_intent,
      currency: 'usd',
      livemode: false,
      status: 'succeeded',
    };
  });
  Object.assign(peable.client.subscriptions, { cancel });
  Object.assign(peable.client, { refunds: { create: createRefund } });

  const submitted = await requestMentionPlusWithdrawal(payer, sourceId, now);
  expect(
    await requestMentionPlusWithdrawal(payer, sourceId, new Date(now.getTime() + day * 1000)),
  ).toEqual(submitted);
  expect(submitted).toMatchObject({
    requestedAt: now,
    accountId: payer,
    sourceId,
    refundMinorUnits: 539,
  });
  await runtime.recoverWithdrawals();
  await runtime.recoverWithdrawals();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledWith(subscription.id, { invoice_now: false, prorate: false });
  expect(createRefund).toHaveBeenCalledTimes(1);
  expect(createRefund).toHaveBeenCalledWith(
    expect.objectContaining({ amount: '539', payment_intent: invoice.payment_intent }),
    expect.anything(),
  );
  expect(sendSystem).toHaveBeenCalledTimes(1);
  expect(sendSystem).toHaveBeenCalledWith(
    expect.objectContaining({ to: email, text: expect.stringContaining(sourceId) }),
  );
  const [withdrawal] = await db
    .select()
    .from(mentionPlusWithdrawals)
    .where(eq(mentionPlusWithdrawals.sourceId, sourceId));
  expect(withdrawal).toMatchObject({
    refundId: 're_plus_fixture',
    acknowledgedAt: expect.any(Date),
    settledAt: expect.any(Date),
  });
  const [source] = await db
    .select()
    .from(accessSubscriptionSources)
    .where(eq(accessSubscriptionSources.id, sourceId));
  expect(source.status).toBe('canceled');
});

it('refunds the whole amount paid when no immediate-start consent was stored on the intent', async () => {
  const { db, peable, runtime, catalogue, offerId } = await fixture();
  const payer = await accessAccount();
  await db.update(users).set({ email: 'unconsented@example.test' }).where(eq(users.id, payer));
  const now = new Date();
  const review = {
    immediateStart: true as const,
    termsVersion: 'integration-fixture',
    renewalDate: mentionPlusFirstRenewal(now, 'month'),
    amountMinorUnits: 599,
    currency: 'USD',
  };
  await startProductPlanCheckout(
    payer,
    {
      expectedSubjectAccountId: payer,
      productId: 'mention',
      offerId,
      offerVersion: 1,
      idempotencyKey: randomUUID(),
    },
    { catalogue, provider: runtime.checkoutProvider, now, plusReview: review },
  );
  const [intent] = await db
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.subjectAccountId, payer));
  if (!intent.providerSessionId) throw new Error('Checkout session missing');
  // A charge that reached fulfilment without the stored express request.
  await db
    .update(personalPlanCheckoutIntents)
    .set({ immediateStartAcceptedAt: null, immediateStartTermsVersion: null })
    .where(eq(personalPlanCheckoutIntents.id, intent.id));

  const day = 86_400;
  const start = Math.floor(now.getTime() / 1000) - 3 * day;
  const { subscription, invoice } = peable.complete(intent.providerSessionId, {
    start,
    end: start + 30 * day,
  });
  await runtime.recoverCheckout(intent.id);
  const [fulfilled] = await db
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.id, intent.id));
  const sourceId = fulfilled.fulfilledSourceId;
  if (!sourceId) throw new Error('Fulfilled source missing');

  const cancel = jest.fn(async () => {
    const row = peable.raw.subscriptions.get(String(subscription.id));
    if (!row) throw new Error('Subscription missing');
    row.status = 'canceled';
    return row;
  });
  const createRefund = jest.fn(async ({ amount, external_ref, payment_intent }) => {
    peable.refund(String(invoice.id), amount);
    return {
      id: 're_plus_unconsented',
      amount,
      external_ref,
      payment_intent,
      currency: 'usd',
      livemode: false,
      status: 'succeeded',
    };
  });
  Object.assign(peable.client.subscriptions, { cancel });
  Object.assign(peable.client, { refunds: { create: createRefund } });

  // Three of thirty days are used, yet nothing may be kept without the consent.
  expect(await requestMentionPlusWithdrawal(payer, sourceId, now)).toMatchObject({
    accountId: payer,
    sourceId,
    refundMinorUnits: 599,
  });
  await runtime.recoverWithdrawals();
  expect(createRefund).toHaveBeenCalledTimes(1);
  expect(createRefund).toHaveBeenCalledWith(
    expect.objectContaining({ amount: '599', payment_intent: invoice.payment_intent }),
    expect.anything(),
  );
  const [withdrawal] = await db
    .select()
    .from(mentionPlusWithdrawals)
    .where(eq(mentionPlusWithdrawals.sourceId, sourceId));
  expect(withdrawal).toMatchObject({
    refundId: 're_plus_unconsented',
    settledAt: expect.any(Date),
  });
});

it('sells Allo Plus through the same reviewed checkout and withdrawal, kept apart from Mention Plus', async () => {
  const { db, peable, runtime, catalogue, offerId } = await plusFixture('allo');
  expect(offerId).toBe('allo_plus_monthly');
  const payer = await accessAccount();
  await db.update(users).set({ email: 'allo@example.test' }).where(eq(users.id, payer));
  const now = new Date();
  const request = {
    expectedSubjectAccountId: payer,
    productId: 'allo',
    offerId,
    offerVersion: 1,
    idempotencyKey: randomUUID(),
  };
  const dependencies = { catalogue, provider: runtime.checkoutProvider, now };
  // No review, no Allo Plus checkout: the same consumer-rights gate as Mention Plus.
  expect(await startProductPlanCheckout(payer, request, dependencies)).toMatchObject({
    state: 'unconfigured',
  });
  const review = {
    immediateStart: true as const,
    termsVersion: 'integration-fixture',
    renewalDate: mentionPlusFirstRenewal(now, 'month'),
    amountMinorUnits: 599,
    currency: 'USD',
  };
  await expect(
    startProductPlanCheckout(payer, request, {
      ...dependencies,
      plusReview: { ...review, termsVersion: 'older-terms' },
    }),
  ).rejects.toThrow('Review the current Allo Plus terms');
  expect(
    await startProductPlanCheckout(payer, request, { ...dependencies, plusReview: review }),
  ).toMatchObject({ state: 'pending' });
  const [intent] = await db
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.subjectAccountId, payer));
  expect(intent).toMatchObject({ offerId, immediateStartTermsVersion: review.termsVersion });
  if (!intent.providerSessionId) throw new Error('Checkout session missing');

  const day = 86_400;
  const start = Math.floor(now.getTime() / 1000) - 3 * day;
  const { subscription, invoice } = peable.complete(intent.providerSessionId, {
    start,
    end: start + 30 * day,
  });
  await runtime.recoverCheckout(intent.id);
  const [fulfilled] = await db
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.id, intent.id));
  const sourceId = fulfilled.fulfilledSourceId;
  if (!sourceId) throw new Error('Fulfilled source missing');
  // Each product lists its own subscriptions only.
  expect(await listMentionPlusWithdrawals(payer, now, 'allo')).toEqual([
    { sourceId, requestedAt: null },
  ]);
  expect(await listMentionPlusWithdrawals(payer, now, 'mention')).toEqual([]);
  await expect(requestMentionPlusWithdrawal(payer, sourceId, now, 'mention')).rejects.toThrow(
    'Withdrawal unavailable',
  );

  Object.assign(peable.client.subscriptions, {
    cancel: jest.fn(async () => {
      const row = peable.raw.subscriptions.get(String(subscription.id));
      if (!row) throw new Error('Subscription missing');
      row.status = 'canceled';
      return row;
    }),
  });
  const createRefund = jest.fn(async ({ amount, external_ref, payment_intent }) => {
    peable.refund(String(invoice.id), amount);
    return {
      id: 're_allo_plus_fixture',
      amount,
      external_ref,
      payment_intent,
      currency: 'usd',
      livemode: false,
      status: 'succeeded',
    };
  });
  Object.assign(peable.client, { refunds: { create: createRefund } });
  expect(await requestMentionPlusWithdrawal(payer, sourceId, now, 'allo')).toMatchObject({
    accountId: payer,
    sourceId,
  });
  await runtime.recoverWithdrawals();
  expect(createRefund).toHaveBeenCalledWith(
    expect.objectContaining({ external_ref: `oxy-allo-plus-withdrawal:${sourceId}` }),
    expect.anything(),
  );
  expect(sendSystem).toHaveBeenCalledWith(
    expect.objectContaining({
      to: 'allo@example.test',
      subject: 'Allo Plus withdrawal acknowledgement',
    }),
  );
});
