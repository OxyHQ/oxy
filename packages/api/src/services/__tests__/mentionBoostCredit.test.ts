import { randomUUID } from 'node:crypto';
import { and, eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import {
  accessGrants,
  accountMembers,
  applications,
  mentionBoostCreditEquivalents,
  mentionBoostCreditEvents,
  mentionBoostCreditGrants,
  mentionBoostCreditReceipts,
  organizationProfiles,
  users,
} from '../../db/schema';
import { createTestDatabase, dropTestDatabase } from '../../db/testDatabase';
import { accessAccount } from '../__fixtures__/productAccessFixtures';
import {
  addUtcMonths,
  allowanceMonth,
  consumeBoostCredit,
  readBoostCreditBalance,
  resolveBoostCredit,
} from '../mentionBoostCredit.service';
import { oxyOneCreatorBusinessCatalogue } from '../oxyOneCreatorBusinessCatalogue';
import {
  recordProductAccessPeriod,
  registerProductAccessConfiguration,
  updateProductAccessSourceState,
} from '../productAccessPersistence.service';

const prior = process.env;
let sandbox: string;
beforeAll(async () => {
  sandbox = await createTestDatabase({ assignEnv: false, billingSandboxNamespace: 'test:test' });
  process.env = {
    ...prior,
    DATABASE_URL: sandbox,
    STRIPE_SECRET_KEY: ['sk', 'test', 'offline_fixture'].join('_'),
    BILLING_PROCESSOR_ENVIRONMENT: 'test',
  };
  await connectPostgres();
}, 70_000);
afterAll(async () => {
  await closePostgres();
  process.env = prior;
  if (sandbox) await dropTestDatabase(sandbox);
}, 20_000);

const DAY = 86_400_000;
// The smallest shared scale for the configured USD and EUR equivalents.
const usdUnits = (cents: number) => cents * 23;
const OFFER = 'oxy_one_business_pro_monthly';
const ANNUAL_OFFER = 'oxy_one_business_pro_annual';
const namespace = { mode: 'test', environment: 'test' } as const;
const providerBinding = { providerAccountRef: 'merch_boost_fixture', ...namespace };

/** The Business Pro offers and their products are registered once, in the shared ledger. */
let setup: Promise<{ ownerId: string; appId: string }> | undefined;
function register() {
  setup ??= (async () => {
    const owner = await accessAccount();
    const [app] = await getDb()
      .insert(applications)
      .values({ name: 'Boost fixture', ownerAccountId: owner })
      .returning();
    const { offers } = oxyOneCreatorBusinessCatalogue();
    const products = [
      ...new Set(offers.flatMap((offer) => offer.benefits.map((benefit) => benefit.productId))),
    ].map((id) => ({
      schemaVersion: 1 as const,
      id,
      ownerAccountId: owner as never,
      applicationId: app.id as never,
    }));
    await registerProductAccessConfiguration({ products, offers });
    return { ownerId: owner, appId: app.id };
  })();
  return setup;
}

async function organisation() {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .insert(users)
      .values({
        kind: 'organization',
        username: `boost-${randomUUID().slice(0, 8)}`,
        color: 'blue',
      })
      .returning({ id: users.id });
    await tx
      .insert(organizationProfiles)
      .values({ accountId: row.id, claimStatus: 'claimed', status: 'active' });
    return row.id;
  });
}
async function member(organisationId: string, role: 'owner' | 'editor' | 'billing' = 'owner') {
  const person = await accessAccount();
  await getDb()
    .insert(accountMembers)
    .values({ accountId: organisationId, memberUserId: person, role });
  return person;
}

/** An active Business subscription whose first paid segment starts at `start`. */
async function subscribe(organisationId: string, start: Date, offerId = OFFER, months = 1) {
  const period = { start: start.toISOString(), end: addUtcMonths(start, months).toISOString() };
  const id = randomUUID();
  await recordProductAccessPeriod({
    source: {
      schemaVersion: 1,
      id,
      beneficiaryAccountId: organisationId as never,
      payerAccountId: organisationId as never,
      provider: 'peable',
      providerSubscriptionId: `sub_${id}`,
      status: 'active',
      period,
      cancelAtPeriodEnd: false,
    },
    segment: {
      schemaVersion: 1,
      id: randomUUID(),
      subscriptionId: id,
      beneficiaryAccountId: organisationId as never,
      offerId,
      offerVersion: 1,
      origin: 'bundle',
      period,
    },
    providerObservedAt: start,
    providerBinding,
  });
  return id;
}
async function renew(sourceId: string, organisationId: string, start: Date, months = 1) {
  const period = { start: start.toISOString(), end: addUtcMonths(start, months).toISOString() };
  await recordProductAccessPeriod({
    source: {
      schemaVersion: 1,
      id: sourceId,
      beneficiaryAccountId: organisationId as never,
      payerAccountId: organisationId as never,
      provider: 'peable',
      providerSubscriptionId: `sub_${sourceId}`,
      status: 'active',
      period,
      cancelAtPeriodEnd: false,
    },
    segment: {
      schemaVersion: 1,
      id: randomUUID(),
      subscriptionId: sourceId,
      beneficiaryAccountId: organisationId as never,
      offerId: OFFER,
      offerVersion: 1,
      origin: 'bundle',
      period,
    },
    providerObservedAt: start,
    providerBinding,
    advanceSourceSnapshot: true,
    allowHistoricalPaidSegment: true,
  });
}

async function business(options: { start?: Date; offerId?: string; months?: number } = {}) {
  await register();
  const org = await organisation();
  const payer = await member(org);
  const start = options.start ?? new Date(Date.now() - 2 * DAY);
  const sourceId = await subscribe(org, start, options.offerId, options.months);
  return { org, payer, start, sourceId };
}

const key = () => `contribution-${randomUUID()}`;
const grantRows = (org: string) =>
  getDb()
    .select()
    .from(mentionBoostCreditGrants)
    .where(eq(mentionBoostCreditGrants.organisationId, org));

describe('allowance months', () => {
  test('are anchored on the subscription start and clamp at month end', () => {
    const anchor = new Date('2026-01-31T10:00:00Z');
    expect(allowanceMonth(anchor, new Date('2026-02-15T00:00:00Z'))).toEqual({
      start: new Date('2026-01-31T10:00:00Z'),
      end: new Date('2026-02-28T10:00:00Z'),
    });
    expect(allowanceMonth(anchor, new Date('2026-03-01T00:00:00Z'))?.start).toEqual(
      new Date('2026-02-28T10:00:00Z'),
    );
    expect(allowanceMonth(anchor, new Date('2025-12-01T00:00:00Z'))).toBeUndefined();
  });
});

describe('the Business Boost allowance', () => {
  test('is zero with a null period for a payer with no active Business subscription', async () => {
    await register();
    const stranger = await accessAccount();
    await expect(readBoostCreditBalance(stranger, 'USD')).resolves.toEqual({
      remainingAmountMinorUnits: 0,
      currency: 'USD',
      billingPeriodId: null,
      periodEndsAt: null,
    });
  });

  test('issues one USD-denominated grant per subscription and month', async () => {
    const { org, payer, start } = await business();
    const first = await readBoostCreditBalance(payer, 'USD');
    const second = await readBoostCreditBalance(payer, 'USD');
    expect(first).toEqual({
      remainingAmountMinorUnits: 5000,
      currency: 'USD',
      billingPeriodId: expect.any(String),
      periodEndsAt: addUtcMonths(start, 1).toISOString(),
    });
    expect(second).toEqual(first);
    const rows = await grantRows(org);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ usdAmountMinorUnits: 5000, totalUnits: usdUnits(5000) });
    const issued = await getDb()
      .select()
      .from(mentionBoostCreditEvents)
      .where(eq(mentionBoostCreditEvents.grantId, rows[0].id));
    expect(issued.map((event) => event.kind)).toEqual(['issued']);
  });

  test('concurrent first reads still issue exactly one grant', async () => {
    const { org, payer } = await business();
    await Promise.all([1, 2, 3, 4].map(() => readBoostCreditBalance(payer, 'USD')));
    expect(await grantRows(org)).toHaveLength(1);
  });

  test('needs a member who can manage the organisation billing', async () => {
    const { org } = await business();
    const editor = await member(org, 'editor');
    const billing = await member(org, 'billing');
    await expect(readBoostCreditBalance(editor, 'USD')).resolves.toMatchObject({
      remainingAmountMinorUnits: 0,
      billingPeriodId: null,
    });
    await expect(readBoostCreditBalance(billing, 'USD')).resolves.toMatchObject({
      remainingAmountMinorUnits: 5000,
    });
  });

  test('shows USD 50 and EUR 46 from the same monthly grant independent of payment currency', async () => {
    const { org, payer } = await business();
    const usd = await readBoostCreditBalance(payer, 'USD');
    const eur = await readBoostCreditBalance(payer, 'EUR');
    expect(usd).toMatchObject({ remainingAmountMinorUnits: 5000, currency: 'USD' });
    expect(eur).toMatchObject({
      remainingAmountMinorUnits: 4600,
      currency: 'EUR',
      billingPeriodId: usd.billingPeriodId,
      periodEndsAt: usd.periodEndsAt,
    });
    const [grant] = await grantRows(org);
    expect(
      await getDb()
        .select()
        .from(mentionBoostCreditEquivalents)
        .where(eq(mentionBoostCreditEquivalents.grantId, grant.id)),
    ).toEqual(
      expect.arrayContaining([
        { grantId: grant.id, currency: 'USD', amountMinorUnits: 5000 },
        { grantId: grant.id, currency: 'EUR', amountMinorUnits: 4600 },
      ]),
    );
  });

  test('refuses an unconfigured currency before the payment remainder is calculated', async () => {
    const { payer } = await business();
    await expect(readBoostCreditBalance(payer, 'JPY')).rejects.toMatchObject({
      statusCode: 422,
      code: 'BOOST_CREDIT_CURRENCY_UNSUPPORTED',
    });
  });

  test('renews every month on annual billing and not on a paid-period renewal', async () => {
    const start = new Date(Date.now() - 70 * DAY);
    const { org, payer } = await business({ start, offerId: ANNUAL_OFFER, months: 12 });
    const now = new Date();
    const month = allowanceMonth(start, now);
    const balance = await readBoostCreditBalance(payer, 'USD', { now });
    expect(balance.periodEndsAt).toBe(month?.end.toISOString());
    expect((await grantRows(org))[0].periodStart).toEqual(month?.start);
    const later = new Date(now.getTime() + 40 * DAY);
    const next = await readBoostCreditBalance(payer, 'USD', { now: later });
    expect(next.billingPeriodId).not.toBe(balance.billingPeriodId);
    expect(next.remainingAmountMinorUnits).toBe(5000);
    expect(await grantRows(org)).toHaveLength(2);
  });

  test('a monthly renewal continues the same allowance months', async () => {
    const start = new Date(Date.now() - 20 * DAY);
    const { org, payer, sourceId } = await business({ start });
    const a = await readBoostCreditBalance(payer, 'USD');
    const nextStart = addUtcMonths(start, 1);
    await renew(sourceId, org, nextStart);
    const now = new Date(nextStart.getTime() + DAY);
    const b = await readBoostCreditBalance(payer, 'USD', { now });
    expect(b.billingPeriodId).not.toBe(a.billingPeriodId);
    expect((await grantRows(org)).map((row) => row.periodStart.getTime()).sort()).toEqual([
      start.getTime(),
      nextStart.getTime(),
    ]);
  });

  test('a canceled subscription or a revoked grant holds no allowance', async () => {
    const { org, payer, start, sourceId } = await business();
    await readBoostCreditBalance(payer, 'USD');
    const none = { remainingAmountMinorUnits: 0, billingPeriodId: null };
    await updateProductAccessSourceState({
      sourceId,
      productId: 'mention',
      providerObservedAt: new Date(),
      providerBinding,
      status: 'canceled',
      period: { start: start.toISOString(), end: addUtcMonths(start, 1).toISOString() },
      cancelAtPeriodEnd: true,
    });
    await expect(readBoostCreditBalance(payer, 'USD')).resolves.toMatchObject(none);

    const revoked = await business();
    await readBoostCreditBalance(revoked.payer, 'USD');
    await getDb()
      .update(accessGrants)
      .set({ revokedAt: new Date() })
      .where(eq(accessGrants.beneficiaryAccountId, revoked.org));
    await expect(readBoostCreditBalance(revoked.payer, 'USD')).resolves.toMatchObject(none);
    expect(org).not.toBe(revoked.org);
  });

  test('unspent allowance expires with its month, once, and is recorded', async () => {
    const start = new Date(Date.now() - 2 * DAY);
    const { org, payer } = await business({ start });
    await readBoostCreditBalance(payer, 'USD');
    const after = new Date(addUtcMonths(start, 1).getTime() + DAY);
    await readBoostCreditBalance(payer, 'USD', { now: after });
    await readBoostCreditBalance(payer, 'USD', { now: after });
    const [old] = (await grantRows(org)).sort(
      (a, b) => a.periodStart.getTime() - b.periodStart.getTime(),
    );
    expect(old).toMatchObject({ availableUnits: 0, expiredUnits: usdUnits(5000) });
    const events = await getDb()
      .select()
      .from(mentionBoostCreditEvents)
      .where(eq(mentionBoostCreditEvents.grantId, old.id));
    expect(events.map((event) => event.kind).sort()).toEqual(['expired', 'issued']);
  });
});

describe('spending the allowance', () => {
  test('debits the grant before the card and returns the immutable split', async () => {
    const { org, payer } = await business();
    const { billingPeriodId } = await readBoostCreditBalance(payer, 'USD');
    const checkoutKey = key();
    const request = { checkoutKey, billingPeriodId, amountMinorUnits: 7000, currency: 'USD' };
    const receipt = await consumeBoostCredit(payer, request);
    expect(receipt).toEqual({
      consumptionId: expect.any(String),
      checkoutKey,
      billingPeriodId,
      currency: 'USD',
      creditAmountMinorUnits: 5000,
      checkoutAmountMinorUnits: 2000,
      grantUsdAmountMinorUnits: 5000,
      grantEquivalentMinorUnits: 5000,
      state: 'held',
    });
    expect((await grantRows(org))[0]).toMatchObject({
      availableUnits: 0,
      heldUnits: usdUnits(5000),
    });
    await expect(consumeBoostCredit(payer, request)).resolves.toEqual(receipt);
    expect((await grantRows(org))[0].heldUnits).toBe(usdUnits(5000));
  });

  test('EUR and USD debits share one balance and replay the recorded equivalent exactly', async () => {
    const { org, payer } = await business();
    const { billingPeriodId } = await readBoostCreditBalance(payer, 'EUR');
    const eur = { checkoutKey: key(), billingPeriodId, amountMinorUnits: 1001, currency: 'EUR' };
    const funded = await consumeBoostCredit(payer, eur);
    expect(funded).toMatchObject({
      creditAmountMinorUnits: 1001,
      checkoutAmountMinorUnits: 0,
      grantUsdAmountMinorUnits: 5000,
      grantEquivalentMinorUnits: 4600,
      currency: 'EUR',
      state: 'settled',
    });
    expect(await readBoostCreditBalance(payer, 'EUR')).toMatchObject({
      remainingAmountMinorUnits: 3599,
    });
    expect(await readBoostCreditBalance(payer, 'USD')).toMatchObject({
      remainingAmountMinorUnits: 3911,
    });

    const usd = { checkoutKey: key(), billingPeriodId, amountMinorUnits: 5000, currency: 'USD' };
    expect(await consumeBoostCredit(payer, usd)).toMatchObject({
      creditAmountMinorUnits: 3911,
      checkoutAmountMinorUnits: 1089,
      grantEquivalentMinorUnits: 5000,
    });
    expect(await readBoostCreditBalance(payer, 'EUR')).toMatchObject({
      remainingAmountMinorUnits: 0,
    });
    expect(
      await resolveBoostCredit(payer, { checkoutKey: usd.checkoutKey, outcome: 'never_paid' }),
    ).toMatchObject({ state: 'released', creditAmountMinorUnits: 3911 });
    expect(await readBoostCreditBalance(payer, 'EUR')).toMatchObject({
      remainingAmountMinorUnits: 3599,
    });
    expect(await consumeBoostCredit(payer, eur)).toEqual(funded);
    const [grant] = await grantRows(org);
    expect(grant.settledUnits).toBe(1001 * 25);
    expect(grant.availableUnits + grant.settledUnits).toBe(grant.totalUnits);
  });

  test('a covered contribution needs no card and is final at once', async () => {
    const { org, payer } = await business();
    const { billingPeriodId } = await readBoostCreditBalance(payer, 'USD');
    const receipt = await consumeBoostCredit(payer, {
      checkoutKey: key(),
      billingPeriodId,
      amountMinorUnits: 3000,
      currency: 'USD',
    });
    expect(receipt).toMatchObject({
      creditAmountMinorUnits: 3000,
      checkoutAmountMinorUnits: 0,
      state: 'settled',
    });
    expect((await grantRows(org))[0]).toMatchObject({
      availableUnits: usdUnits(2000),
      settledUnits: usdUnits(3000),
      heldUnits: 0,
    });
    await expect(readBoostCreditBalance(payer, 'USD')).resolves.toMatchObject({
      remainingAmountMinorUnits: 2000,
    });
  });

  test('records a zero-credit receipt, and a replay never picks up a later grant', async () => {
    const payer = await accessAccount();
    const checkoutKey = key();
    const request = { checkoutKey, billingPeriodId: null, amountMinorUnits: 1000, currency: 'USD' };
    const receipt = await consumeBoostCredit(payer, request);
    expect(receipt).toMatchObject({
      billingPeriodId: null,
      creditAmountMinorUnits: 0,
      checkoutAmountMinorUnits: 1000,
      grantUsdAmountMinorUnits: null,
      grantEquivalentMinorUnits: null,
      state: 'settled',
    });
    // The payer becomes eligible afterwards: the same key still answers with the first split.
    const org = await organisation();
    await getDb()
      .insert(accountMembers)
      .values({ accountId: org, memberUserId: payer, role: 'owner' });
    await subscribe(org, new Date(Date.now() - DAY));
    await expect(consumeBoostCredit(payer, request)).resolves.toEqual(receipt);
    // A NEW key from the stale null read is refused until the caller reads again.
    await expect(
      consumeBoostCredit(payer, { ...request, checkoutKey: key() }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'BOOST_CREDIT_PERIOD_CHANGED' });
  });

  test('refuses a stale period, a changed replay and an unsupported currency', async () => {
    const { payer } = await business();
    const { billingPeriodId } = await readBoostCreditBalance(payer, 'USD');
    const base = { billingPeriodId, amountMinorUnits: 1000, currency: 'USD' };
    await expect(
      consumeBoostCredit(payer, { ...base, checkoutKey: key(), billingPeriodId: 'gone' }),
    ).rejects.toMatchObject({ code: 'BOOST_CREDIT_PERIOD_CHANGED' });
    await expect(
      consumeBoostCredit(payer, { ...base, checkoutKey: key(), currency: 'JPY' }),
    ).rejects.toMatchObject({ statusCode: 422, code: 'BOOST_CREDIT_CURRENCY_UNSUPPORTED' });
    const checkoutKey = key();
    await consumeBoostCredit(payer, { ...base, checkoutKey });
    for (const changed of [
      { ...base, checkoutKey, amountMinorUnits: 1001 },
      { ...base, checkoutKey, billingPeriodId: null },
      { ...base, checkoutKey, currency: 'EUR' },
    ])
      await expect(consumeBoostCredit(payer, changed)).rejects.toMatchObject({
        code: 'IDEMPOTENCY_CONFLICT',
      });
  });

  test('a replay after the month rolled over returns the original receipt', async () => {
    const start = new Date(Date.now() - 2 * DAY);
    const { org, payer, sourceId } = await business({ start });
    const { billingPeriodId } = await readBoostCreditBalance(payer, 'EUR');
    const request = {
      checkoutKey: key(),
      billingPeriodId,
      amountMinorUnits: 8000,
      currency: 'EUR',
    };
    const receipt = await consumeBoostCredit(payer, request);
    const nextStart = addUtcMonths(start, 1);
    await renew(sourceId, org, nextStart);
    const now = new Date(nextStart.getTime() + DAY);
    await expect(consumeBoostCredit(payer, request, { now })).resolves.toEqual(receipt);
    // ...and the new month's grant is untouched by it.
    expect(await grantRows(org)).toHaveLength(1);
    await readBoostCreditBalance(payer, 'USD', { now });
    expect((await grantRows(org)).find((row) => row.id !== billingPeriodId)).toMatchObject({
      availableUnits: usdUnits(5000),
    });
  });

  test('concurrent USD and EUR debits share one balance, and one key debits once', async () => {
    const { org, payer } = await business();
    const { billingPeriodId } = await readBoostCreditBalance(payer, 'USD');
    const spend = (checkoutKey: string, currency: string, amountMinorUnits: number) =>
      consumeBoostCredit(payer, { checkoutKey, billingPeriodId, amountMinorUnits, currency });
    const usdKey = key();
    const [usd, retry, eur] = await Promise.all([
      spend(usdKey, 'USD', 3000),
      spend(usdKey, 'USD', 3000),
      spend(key(), 'EUR', 2300),
    ]);
    expect(retry).toEqual(usd);
    expect([
      [3000, 1840],
      [2500, 2300],
    ]).toContainEqual([usd.creditAmountMinorUnits, eur.creditAmountMinorUnits]);
    const [grant] = await grantRows(org);
    expect(grant.availableUnits).toBe(0);
    expect(grant.heldUnits + grant.settledUnits).toBe(usdUnits(5000));
  });
});

describe('resolving a held debit', () => {
  async function held() {
    const fixture = await business();
    const { billingPeriodId } = await readBoostCreditBalance(fixture.payer, 'USD');
    const checkoutKey = key();
    const receipt = await consumeBoostCredit(fixture.payer, {
      checkoutKey,
      billingPeriodId,
      amountMinorUnits: 6000,
      currency: 'USD',
    });
    return { ...fixture, checkoutKey, receipt, billingPeriodId };
  }

  test('never_paid restores the original grant once; paid makes it final', async () => {
    const { org, payer, checkoutKey, receipt } = await held();
    const released = await resolveBoostCredit(payer, { checkoutKey, outcome: 'never_paid' });
    expect(released).toEqual({ ...receipt, state: 'released' });
    await expect(
      resolveBoostCredit(payer, { checkoutKey, outcome: 'never_paid' }),
    ).resolves.toEqual(released);
    expect((await grantRows(org))[0]).toMatchObject({
      availableUnits: usdUnits(5000),
      heldUnits: 0,
    });
    await expect(resolveBoostCredit(payer, { checkoutKey, outcome: 'paid' })).rejects.toMatchObject(
      { code: 'IDEMPOTENCY_CONFLICT' },
    );

    const second = await held();
    const settled = await resolveBoostCredit(second.payer, {
      checkoutKey: second.checkoutKey,
      outcome: 'paid',
    });
    expect(settled).toEqual({ ...second.receipt, state: 'settled' });
    await expect(
      resolveBoostCredit(second.payer, { checkoutKey: second.checkoutKey, outcome: 'paid' }),
    ).resolves.toEqual(settled);
    await expect(
      resolveBoostCredit(second.payer, { checkoutKey: second.checkoutKey, outcome: 'never_paid' }),
    ).rejects.toMatchObject({ code: 'BOOST_CREDIT_SETTLED' });
    expect((await grantRows(second.org))[0]).toMatchObject({
      settledUnits: usdUnits(5000),
      availableUnits: 0,
    });
  });

  test('a covered or zero-credit receipt has no card part to call unpaid', async () => {
    const { payer } = await business();
    const { billingPeriodId } = await readBoostCreditBalance(payer, 'USD');
    const checkoutKey = key();
    await consumeBoostCredit(payer, {
      checkoutKey,
      billingPeriodId,
      amountMinorUnits: 1000,
      currency: 'USD',
    });
    await expect(
      resolveBoostCredit(payer, { checkoutKey, outcome: 'never_paid' }),
    ).rejects.toMatchObject({ code: 'BOOST_CREDIT_SETTLED' });
    await expect(
      resolveBoostCredit(payer, { checkoutKey: key(), outcome: 'paid' }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'BOOST_CREDIT_NOT_FOUND' });
  });

  test('restoring after the month ended expires the amount, never funds a later grant', async () => {
    const start = new Date(Date.now() - 2 * DAY);
    const { org, payer, sourceId } = await business({ start });
    const { billingPeriodId } = await readBoostCreditBalance(payer, 'USD');
    const checkoutKey = key();
    await consumeBoostCredit(payer, {
      checkoutKey,
      billingPeriodId,
      amountMinorUnits: 6000,
      currency: 'USD',
    });
    const nextStart = addUtcMonths(start, 1);
    await renew(sourceId, org, nextStart);
    const now = new Date(nextStart.getTime() + DAY);
    await readBoostCreditBalance(payer, 'USD', { now });
    // Eligibility is gone entirely; the held debit can still be resolved.
    await getDb()
      .update(accessGrants)
      .set({ revokedAt: now })
      .where(eq(accessGrants.beneficiaryAccountId, org));
    const released = await resolveBoostCredit(
      payer,
      { checkoutKey, outcome: 'never_paid' },
      { now },
    );
    expect(released.state).toBe('released');
    const rows = await grantRows(org);
    const original = rows.find((row) => row.id === billingPeriodId);
    const later = rows.find((row) => row.id !== billingPeriodId);
    expect(original).toMatchObject({
      availableUnits: 0,
      heldUnits: 0,
      expiredUnits: usdUnits(5000),
    });
    expect(later).toMatchObject({ availableUnits: usdUnits(5000) });
    const history = await getDb()
      .select()
      .from(mentionBoostCreditEvents)
      .where(eq(mentionBoostCreditEvents.grantId, billingPeriodId as string));
    expect(history.map((event) => event.kind).sort()).toEqual(
      ['expired', 'held', 'issued', 'released'].sort(),
    );
  });

  test('records every debit, hold, settlement and release in an append-only history', async () => {
    const { org, payer, checkoutKey } = await held();
    await resolveBoostCredit(payer, { checkoutKey, outcome: 'paid' });
    const [grant] = await grantRows(org);
    const history = await getDb()
      .select()
      .from(mentionBoostCreditEvents)
      .where(eq(mentionBoostCreditEvents.grantId, grant.id));
    expect(history.map((event) => [event.kind, event.units]).sort()).toEqual(
      [
        ['held', usdUnits(5000)],
        ['issued', usdUnits(5000)],
        ['settled', usdUnits(5000)],
      ].sort(),
    );
    await expect(
      getDb()
        .update(mentionBoostCreditEvents)
        .set({ units: 1 })
        .where(eq(mentionBoostCreditEvents.id, history[0].id)),
    ).rejects.toThrow();
    await expect(
      getDb()
        .update(mentionBoostCreditReceipts)
        .set({ creditMinorUnits: 1 })
        .where(and(eq(mentionBoostCreditReceipts.checkoutKey, checkoutKey))),
    ).rejects.toThrow();
  });
});
