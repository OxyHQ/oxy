import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from '@oxy.so/db/drizzle';
import {
  OXY_ONE_PERSONAL_BENEFITS,
  OXY_ONE_PERSONAL_PLANS,
  STANDALONE_PLUS_PRODUCTS,
  type StandalonePlusProduct,
} from '@oxy.so/contracts';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import {
  applications,
  mentionPlusWithdrawals,
  personalPlanCheckoutIntents,
  users,
} from '../../db/schema';
import { createTestDatabase, dropTestDatabase } from '../../db/testDatabase';
import { nativePeable } from '../__fixtures__/nativePeable';
import { accessAccount } from '../__fixtures__/productAccessFixtures';
import { mentionPlusFirstRenewal } from '../mentionPlusCheckoutPolicy';
import { requestMentionPlusWithdrawal } from '../mentionPlusWithdrawal.service';
import { createPeablePersonalRuntime } from '../peablePersonalRuntime.service';
import {
  startPersonalPlanCheckout,
  startProductPlanCheckout,
} from '../personalPlanCheckout.service';
import {
  readSubjectProductGrantSnapshot,
  registerProductAccessConfiguration,
} from '../productAccessPersistence.service';
import {
  EMPTY_PRODUCT_BILLING_CATALOGUE,
  productBillingCatalogueSchema,
} from '../productBillingCatalogue.service';

jest.mock('../accountEmail.mail', () => ({
  ...jest.requireActual('../accountEmail.mail'),
  sendSystem: jest.fn().mockResolvedValue(undefined),
}));

const environment = process.env;
const namespace = { mode: 'test', environment: 'test' } as const;
const secret = 'whsec_switch_fixture';
const day = 86_400;
const oneOfferId = 'switch_bundle_fixture';
const mention = { kind: 'capability', productId: 'mention', key: 'plus' } as const;
const oneMonthlyAmount = OXY_ONE_PERSONAL_PLANS.Pro.monthlyPrice;
let sandbox: string;
let temporary: string;
let app: typeof applications.$inferSelect;
let owner: string;

beforeAll(async () => {
  sandbox = await createTestDatabase({ assignEnv: false, billingSandboxNamespace: 'test:test' });
  temporary = await mkdtemp(join(tmpdir(), 'peable-plus-switch-'));
  process.env = {
    ...environment,
    DATABASE_URL: sandbox,
    STRIPE_SECRET_KEY: ['sk', 'test', 'offline_fixture'].join('_'),
    BILLING_PROCESSOR_ENVIRONMENT: 'test',
    BILLING_MENTION_PLUS_CHECKOUT_ENABLED: 'true',
    BILLING_MENTION_PLUS_WITHDRAWAL_ENABLED: 'true',
    BILLING_MENTION_PLUS_TERMS_VERSION: 'switch-fixture',
  };
  await connectPostgres();
  owner = await accessAccount();
  [app] = await getDb()
    .insert(applications)
    .values({ name: 'Oxy One switch fixture', ownerAccountId: owner })
    .returning();
}, 70_000);

afterAll(async () => {
  await closePostgres();
  process.env = environment;
  if (sandbox) await dropTestDatabase(sandbox);
  if (temporary) await rm(temporary, { recursive: true, force: true });
}, 20_000);

async function fixture(
  interval: 'month' | 'year' = 'month',
  elapsedDays = 15,
  product: StandalonePlusProduct = STANDALONE_PLUS_PRODUCTS.mention,
) {
  const payer = await accessAccount();
  await getDb().update(users).set({ email: 'payer@example.test' }).where(eq(users.id, payer));
  let timestamp = Math.floor(Date.now() / 1000);
  const clock = () => new Date(timestamp * 1000);
  const merchant = { id: 'merch_switch_fixture', oxy_app_id: app.id, environment: 'test' };
  const peable = nativePeable({ merchant, livemode: false, now: () => clock().getTime() });
  const monthly = 599;
  const annual = 5750;
  const amount = interval === 'month' ? monthly : annual;
  const plusOfferId = product.offers[interval].offerId;
  // A frozen offer keeps its benefits: each product's fixture bundle is its own offer.
  const bundleOfferId =
    product === STANDALONE_PLUS_PRODUCTS.mention
      ? oneOfferId
      : `${oneOfferId}_${product.productId}`;
  const plusBenefit = {
    kind: 'capability',
    productId: product.productId,
    key: product.capabilityKey,
  } as const;
  const plusPrice = peable.price({ unitAmount: amount, interval });
  const onePrice = peable.price({ unitAmount: oneMonthlyAmount, interval: 'month' });
  // Oxy One Pro's own Plus benefits: Mention Plus and Homiio+, never Allo Plus.
  const onePlus = OXY_ONE_PERSONAL_BENEFITS.pro.filter(
    (benefit) =>
      benefit.kind === 'capability' &&
      benefit.key === 'plus' &&
      (benefit.productId === mention.productId || benefit.productId === product.productId),
  );
  const oneBenefits = onePlus.map(({ displayName: _, ...benefit }) => benefit);
  const catalogue = productBillingCatalogueSchema.parse({
    ...EMPTY_PRODUCT_BILLING_CATALOGUE,
    products: [...new Set(['mention', product.productId])].map((id) => ({
      schemaVersion: 1,
      id,
      ownerAccountId: owner,
      applicationId: app.id,
    })),
    offers: [
      {
        schemaVersion: 1,
        id: plusOfferId,
        version: 1,
        kind: 'individual',
        benefits: [plusBenefit],
      },
      { schemaVersion: 1, id: bundleOfferId, version: 1, kind: 'bundle', benefits: oneBenefits },
    ],
    personalPlans: [
      {
        offerId: bundleOfferId,
        offerVersion: 1,
        kind: 'oxy_one',
        audience: 'personal',
        displayName: 'Oxy One fixture',
        benefitNames: onePlus.map(({ displayName }) => displayName),
        price: {
          currency: 'USD',
          amountMinorUnits: oneMonthlyAmount,
          interval: 'month',
          trial: 'none',
          taxTreatment: 'inclusive',
          merchantTotal: 'final',
        },
      },
    ],
    productPlans: [
      {
        productId: product.productId,
        offerId: plusOfferId,
        offerVersion: 1,
        displayName: product.displayName,
        price: {
          currency: 'USD',
          amountMinorUnits: amount,
          interval,
          trial: 'none',
          taxTreatment: 'inclusive',
          merchantTotal: 'final',
        },
      },
    ],
    prices: [
      {
        priceId: plusPrice.id,
        offerId: plusOfferId,
        amountMinorUnits: amount,
        offerKind: 'individual',
        kind: 'existing_product',
        interval,
      },
      {
        priceId: onePrice.id,
        offerId: bundleOfferId,
        amountMinorUnits: oneMonthlyAmount,
        offerKind: 'bundle',
        kind: 'oxy_one',
        interval: 'month',
      },
    ].map((price) => ({
      ...price,
      provider: 'peable',
      providerAccountId: merchant.id,
      ...namespace,
      offerVersion: 1,
      validFrom: '2020-01-01T00:00:00.000Z',
      validUntil: null,
      currency: 'usd',
    })),
  });
  const path = join(temporary, `${payer}.json`);
  await writeFile(path, JSON.stringify(catalogue));
  process.env.BILLING_PRODUCT_CATALOGUE_FILE = path;
  await registerProductAccessConfiguration(catalogue);
  const runtime = createPeablePersonalRuntime(
    peable.client,
    {
      merchantId: merchant.id,
      applicationId: app.id,
      namespace,
      offers: [
        {
          offerId: plusOfferId,
          offerVersion: 1,
          providerPriceId: plusPrice.id,
          kind: 'existing_product',
          amountMinorUnits: amount,
          interval,
        },
        {
          offerId: bundleOfferId,
          offerVersion: 1,
          providerPriceId: onePrice.id,
          kind: 'oxy_one',
          amountMinorUnits: oneMonthlyAmount,
          interval: 'month',
        },
      ],
      portalReturnUrl: 'https://accounts.example.test/',
      checkout: { returnUrl: 'https://accounts.example.test/' },
      purchasesEnabled: true,
      oxyOnePurchasesEnabled: true,
      eventsEnabled: true,
      recoveryEnabled: true,
      recoveryIntervalMilliseconds: 60_000,
    },
    secret,
    { clock },
  );
  const request = (offerId: string) => ({
    expectedSubjectAccountId: payer,
    offerId,
    offerVersion: 1,
    idempotencyKey: randomUUID(),
  });
  const buyPlus = () =>
    startProductPlanCheckout(
      payer,
      { ...request(plusOfferId), productId: product.productId },
      {
        catalogue,
        provider: runtime.checkoutProvider,
        now: clock(),
        plusReview: {
          immediateStart: true,
          termsVersion: 'switch-fixture',
          renewalDate: mentionPlusFirstRenewal(clock(), interval),
          amountMinorUnits: amount,
          currency: 'USD',
        },
      },
    );
  const buyOne = () =>
    startPersonalPlanCheckout(payer, request(bundleOfferId), {
      catalogue,
      provider: runtime.oxyOneCheckoutProvider,
      now: clock(),
    });
  const loadIntent = async (offerId: string) => {
    const [intent] = await getDb()
      .select()
      .from(personalPlanCheckoutIntents)
      .where(
        and(
          eq(personalPlanCheckoutIntents.subjectAccountId, payer),
          eq(personalPlanCheckoutIntents.offerId, offerId),
        ),
      );
    return intent;
  };
  const grants = () => readSubjectProductGrantSnapshot(payer, product.productId, clock());
  const complete = async (offerId: string, start: number, end: number) => {
    const intent = await loadIntent(offerId);
    if (!intent?.providerSessionId) throw new Error('Checkout session missing');
    const result = peable.complete(intent.providerSessionId, { start, end });
    const wake = () =>
      runtime.receive(
        peable.event('checkout.session.completed', {
          id: intent.providerSessionId,
        }),
        `valid:${secret}`,
      );
    return { ...result, intent, wake };
  };
  await buyPlus();
  const startDate = new Date((timestamp - (interval === 'month' ? elapsedDays : 90) * day) * 1000);
  if (interval === 'year') startDate.setUTCDate(Math.min(28, startDate.getUTCDate()));
  const endDate = new Date(startDate);
  if (interval === 'month') endDate.setUTCDate(endDate.getUTCDate() + 30);
  else endDate.setUTCFullYear(endDate.getUTCFullYear() + 1);
  const start = startDate.getTime() / 1000;
  const end = endDate.getTime() / 1000;
  const expectedCredit = Math.floor((amount * (end - timestamp)) / (end - start));
  const plus = await complete(plusOfferId, start, end);
  timestamp -= 1;
  await plus.wake();
  timestamp += 1;
  const newOne = () => complete(bundleOfferId, timestamp, timestamp + 30 * day);
  return {
    bundleOfferId,
    payer,
    clock,
    peable,
    runtime,
    plus,
    expectedCredit,
    buyOne,
    buyPlus,
    grants,
    newOne,
    loadIntent,
    advance(seconds: number) {
      timestamp += seconds;
    },
  };
}

it.each(['month', 'year'] as const)(
  'credits unused %s Mention Plus once and cancels after Oxy One grants access',
  async (interval) => {
    const f = await fixture(interval);
    // A scheduled cancellation still has a paid, active period to credit.
    await f.peable.client.subscriptions.update(String(f.plus.subscription.id), {
      cancel_at_period_end: true,
    });
    const cancelOrbit = f.peable.client.subscriptions.cancel;
    const cancel = jest
      .spyOn(f.peable.client.subscriptions, 'cancel')
      .mockImplementation(async (...args) => {
        expect((await f.grants()).grants.map((grant) => grant.origin)).toEqual(
          expect.arrayContaining(['individual', 'bundle']),
        );
        return cancelOrbit(...args);
      });
    expect(await f.buyOne()).toMatchObject({ state: 'pending' });
    expect(cancel).not.toHaveBeenCalled();
    const one = await f.newOne();
    expect(
      (await Promise.all([one.wake(), one.wake()])).some((result) => result.status === 'recorded'),
    ).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect([...f.peable.raw.creditNotes.values()]).toEqual([
      expect.objectContaining({
        invoice: f.plus.invoice.id,
        credit_amount: String(f.expectedCredit),
        refund_amount: '0',
      }),
    ]);
    expect((await f.grants()).grants.map((grant) => grant.origin)).toEqual(['bundle']);
    await expect(f.buyPlus()).rejects.toMatchObject({ code: 'MENTION_PLUS_INCLUDED_IN_OXY_ONE' });
    expect(f.peable.raw.sessions.size).toBe(2);

    const boundary = Number(one.subscription.current_period_end);
    const renewal = f.peable.renew(String(one.subscription.id), {
      start: boundary,
      end: boundary + 30 * day,
    });
    const invoice = f.peable.raw.invoices.get(String(renewal.id));
    if (!invoice) throw new Error('Renewal invoice missing');
    f.advance(30 * day);
    const paid = String(Math.max(0, oneMonthlyAmount - f.expectedCredit));
    Object.assign(invoice, {
      starting_balance: String(-f.expectedCredit),
      ending_balance: String(Math.min(0, oneMonthlyAmount - f.expectedCredit)),
      amount_due: paid,
      amount_paid: paid,
    });
    const payment = f.peable.raw.payments.get(String(renewal.payment_intent));
    if (!payment) throw new Error('Renewal payment missing');
    payment.amount_received = paid;
    if (paid === '0') invoice.payment_intent = null;
    expect(
      (await f.runtime.recover(String((await f.loadIntent(oneOfferId)).fulfilledSourceId))).status,
    ).toBe('recorded');
    expect((await f.grants()).grants.map((grant) => grant.origin)).toEqual(['bundle']);
  },
);

it('blocks checkout when the unused Plus value cannot be verified', async () => {
  const f = await fixture();
  const invoice = f.peable.raw.invoices.get(String(f.plus.invoice.id));
  if (!invoice) throw new Error('Plus invoice missing');
  invoice.amount_paid = '598';
  await expect(f.buyOne()).rejects.toMatchObject({ code: 'MENTION_PLUS_SWITCH_UNAVAILABLE' });
  expect(await f.loadIntent(oneOfferId)).toBeUndefined();
  expect(f.peable.raw.sessions.size).toBe(1);
});

it('re-reads a partial Plus refund and recovers a lost credit response without issuing again', async () => {
  const f = await fixture();
  await f.buyOne();
  f.peable.refund(String(f.plus.invoice.id), '199');
  const one = await f.newOne();
  const createCredit = f.peable.client.creditNotes.create;
  const create = jest
    .spyOn(f.peable.client.creditNotes, 'create')
    .mockImplementationOnce(async (...args) => {
      await createCredit(...args);
      throw new Error('lost provider response');
    });
  await expect(one.wake()).rejects.toThrow('lost provider response');
  expect((await f.grants()).grants.some((grant) => grant.origin === 'bundle')).toBe(true);
  await one.wake();
  expect(create).toHaveBeenCalledTimes(1);
  expect([...f.peable.raw.creditNotes.values()]).toEqual([
    expect.objectContaining({ credit_amount: '200', refund_amount: '0' }),
  ]);
  expect((await f.loadIntent(oneOfferId)).switchCompletedAt).toBeInstanceOf(Date);
});

it('preserves standalone Plus when the One initial invoice was refunded before fulfillment', async () => {
  const f = await fixture();
  await f.buyOne();
  const one = await f.newOne();
  f.peable.refund(String(one.invoice.id), String(oneMonthlyAmount));
  await one.wake();
  expect((await f.grants()).grants.map((grant) => grant.origin)).toEqual(['individual']);
  expect(f.peable.raw.creditNotes.size).toBe(0);
  expect(f.peable.raw.subscriptions.get(String(f.plus.subscription.id))?.status).toBe('active');
});

it('re-reads a successful mid-period cancellation after its response is lost', async () => {
  const f = await fixture();
  await f.buyOne();
  const one = await f.newOne();
  const cancelOrbit = f.peable.client.subscriptions.cancel;
  const cancel = jest
    .spyOn(f.peable.client.subscriptions, 'cancel')
    .mockImplementationOnce(async (...args) => {
      await cancelOrbit(...args);
      throw new Error('lost cancellation response');
    });
  await expect(one.wake()).rejects.toThrow('lost cancellation response');
  expect(f.peable.raw.creditNotes.size).toBe(0);
  f.advance(day);
  await one.wake();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect([...f.peable.raw.creditNotes.values()]).toEqual([
    expect.objectContaining({ credit_amount: String(f.expectedCredit) }),
  ]);
});

it('credits both paid periods if Plus renews before the One payment webhook is recovered', async () => {
  const f = await fixture();
  await f.buyOne();
  const one = await f.newOne();
  f.advance(16 * day);
  const boundary = Number(f.plus.subscription.current_period_end);
  const renewal = f.peable.renew(String(f.plus.subscription.id), {
    start: boundary,
    end: boundary + 30 * day,
  });
  await one.wake();
  expect([...f.peable.raw.creditNotes.values()]).toEqual([
    expect.objectContaining({ invoice: renewal.id, credit_amount: '599' }),
    expect.objectContaining({
      invoice: f.plus.invoice.id,
      credit_amount: String(f.expectedCredit),
    }),
  ]);
  expect((await f.grants()).grants.map((grant) => grant.origin)).toEqual(['bundle']);
  await one.wake();
  expect(f.peable.raw.creditNotes.size).toBe(2);
});

it('replaces a switch credit when a statutory cash withdrawal settles for the same invoice', async () => {
  const f = await fixture('month', 5);
  await f.buyOne();
  const one = await f.newOne();
  await one.wake();
  const plusIntent = await f.loadIntent('mention_plus_monthly');
  if (!plusIntent.fulfilledSourceId) throw new Error('Plus source missing');
  f.advance(60);
  const withdrawal = await requestMentionPlusWithdrawal(
    f.payer,
    plusIntent.fulfilledSourceId,
    f.clock(),
  );
  f.peable.client.refunds.create = jest.fn(async ({ amount, external_ref, payment_intent }) => {
    const paid = f.peable.refund(String(f.plus.invoice.id), String(amount));
    return {
      id: 're_switch_withdrawal',
      amount,
      external_ref,
      payment_intent,
      livemode: false,
      currency: paid.currency,
      status: 'succeeded',
    } as Awaited<ReturnType<typeof f.peable.client.refunds.create>>;
  });
  await f.runtime.recoverWithdrawals();
  const [recorded] = await getDb()
    .select()
    .from(mentionPlusWithdrawals)
    .where(eq(mentionPlusWithdrawals.sourceId, withdrawal.sourceId));
  expect(recorded.settledAt).toBeInstanceOf(Date);
  expect([...f.peable.raw.creditNotes.values()]).toEqual([
    expect.objectContaining({ status: 'void' }),
  ]);
  expect((await f.grants()).grants.map((grant) => grant.origin)).toEqual(['bundle']);
  await one.wake();
  expect(f.peable.raw.creditNotes.size).toBe(1);
});

it('switches a Homiio+ subscriber to Oxy One: one credit, one cancellation, never billed twice', async () => {
  const f = await fixture('month', 15, STANDALONE_PLUS_PRODUCTS.homiio);
  const cancel = jest.spyOn(f.peable.client.subscriptions, 'cancel');
  const credit = jest.spyOn(f.peable.client.creditNotes, 'create');
  expect(await f.buyOne()).toMatchObject({ state: 'pending' });
  expect((await f.loadIntent(f.bundleOfferId)).switchFromSourceId).toBe(
    (await f.loadIntent('homiio_plus_monthly')).fulfilledSourceId,
  );
  const one = await f.newOne();
  await one.wake();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(f.peable.raw.subscriptions.get(String(f.plus.subscription.id))?.status).toBe('canceled');
  expect([...f.peable.raw.creditNotes.values()]).toEqual([
    expect.objectContaining({
      invoice: f.plus.invoice.id,
      credit_amount: String(f.expectedCredit),
      refund_amount: '0',
    }),
  ]);
  expect(credit).toHaveBeenCalledWith(
    expect.objectContaining({ memo: 'Unused Homiio+ time after switching to Oxy One' }),
    expect.anything(),
  );
  expect((await f.grants()).grants.map((grant) => grant.origin)).toEqual(['bundle']);
  expect((await f.loadIntent(f.bundleOfferId)).switchCompletedAt).toBeInstanceOf(Date);
  await expect(f.buyPlus()).rejects.toMatchObject({
    statusCode: 409,
    code: 'PLUS_INCLUDED_IN_OXY_ONE',
    message: 'Homiio+ is already included in Oxy One',
  });
});

it('refuses Oxy One while the unused Homiio+ value cannot be verified', async () => {
  const f = await fixture('month', 15, STANDALONE_PLUS_PRODUCTS.homiio);
  const invoice = f.peable.raw.invoices.get(String(f.plus.invoice.id));
  if (!invoice) throw new Error('Plus invoice missing');
  invoice.amount_paid = '598';
  await expect(f.buyOne()).rejects.toMatchObject({ code: 'PLUS_SWITCH_UNAVAILABLE' });
  expect(await f.loadIntent(f.bundleOfferId)).toBeUndefined();
});

it('leaves Allo Plus alone when its subscriber buys Oxy One, which does not include it', async () => {
  const f = await fixture('month', 15, STANDALONE_PLUS_PRODUCTS.allo);
  const cancel = jest.spyOn(f.peable.client.subscriptions, 'cancel');
  expect(await f.buyOne()).toMatchObject({ state: 'pending' });
  expect((await f.loadIntent(f.bundleOfferId)).switchFromSourceId).toBeNull();
  const one = await f.newOne();
  await one.wake();
  expect(cancel).not.toHaveBeenCalled();
  expect(f.peable.raw.creditNotes.size).toBe(0);
  expect(f.peable.raw.subscriptions.get(String(f.plus.subscription.id))?.status).toBe('active');
  expect((await f.grants()).grants.map((grant) => grant.origin)).toEqual(['individual']);
});
