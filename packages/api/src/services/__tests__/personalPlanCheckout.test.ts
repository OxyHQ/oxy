import { randomUUID } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { connectPostgres, closePostgres, getDb } from '../../config/postgres';
import { accessGrants, personalPlanCheckoutIntents } from '../../db/schema';
import { productAccessFixture } from '../__fixtures__/productAccessFixtures';
import {
  EMPTY_PRODUCT_BILLING_CATALOGUE,
  productBillingCatalogueSchema,
} from '../productBillingCatalogue.service';
import {
  closePersonalPlanCheckoutFromProvider,
  startPersonalPlanCheckout,
  startProductPlanCheckout,
  resumePersonalPlanCheckout,
  type PersonalCheckoutSnapshot,
  personalCheckoutSnapshotFromIntent,
  type PersonalCheckoutProvider,
} from '../personalPlanCheckout.service';
import { recordProductProviderPeriod } from '../productProviderEvidence.service';
import { createPeablePersonalCheckoutProvider } from '../peablePersonalCheckout.service';
import { nativePeable } from '../__fixtures__/nativePeable';
beforeAll(connectPostgres);
afterAll(closePostgres);
async function fixture(interval: 'month' | 'year' = 'month') {
  const f = await productAccessFixture();
  const amountMinorUnits = interval === 'year' ? 28790 : 2999;
  const catalogue = productBillingCatalogueSchema.parse({
    ...EMPTY_PRODUCT_BILLING_CATALOGUE,
    products: f.products,
    offers: f.offers,
    personalPlans: [
      {
        offerId: f.offers[0].id,
        offerVersion: 1,
        displayName: 'Synthetic bundle',
        kind: 'oxy_one',
        audience: 'personal',
        benefitNames: ['Synthetic first', 'Synthetic second'],
        price: {
          currency: 'USD',
          amountMinorUnits,
          interval,
          trial: 'none',
          taxTreatment: 'inclusive',
          merchantTotal: 'final',
        },
      },
    ],
    prices: [
      {
        priceId: 'price_synthetic',
        provider: 'peable',
        providerAccountId: 'merch_synthetic',
        mode: 'live',
        environment: 'production',
        offerId: f.offers[0].id,
        offerVersion: 1,
        validFrom: '2026-01-01T00:00:00.000Z',
        validUntil: null,
        currency: 'usd',
        amountMinorUnits,
        interval,
        offerKind: 'bundle',
        kind: 'oxy_one',
      },
    ],
  });
  const request = {
    expectedSubjectAccountId: f.payer,
    offerId: f.offers[0].id,
    offerVersion: 1,
    idempotencyKey: randomUUID(),
  };
  const create = jest.fn(async (input: { intentId: string }) => ({
    sessionId: `synthetic_${input.intentId}`,
    checkoutUrl: `https://checkout.invalid/${input.intentId}`,
  }));
  const provider: PersonalCheckoutProvider = { kind: 'synthetic', create };
  return { ...f, catalogue, request, provider, create };
}
it('keeps HTTP-equivalent provider absence and empty offers unconfigured; grants nothing', async () => {
  const f = await fixture();
  expect(await startPersonalPlanCheckout(f.payer, f.request, { catalogue: f.catalogue })).toEqual({
    state: 'unconfigured',
    reason: 'provider_unconfigured',
  });
  expect(
    await startPersonalPlanCheckout(f.payer, f.request, {
      catalogue: EMPTY_PRODUCT_BILLING_CATALOGUE,
    }),
  ).toEqual({ state: 'unconfigured', reason: 'offer_unconfigured' });
  expect(f.create).not.toHaveBeenCalled();
  expect(
    await getDb()
      .select()
      .from(personalPlanCheckoutIntents)
      .where(eq(personalPlanCheckoutIntents.subjectAccountId, f.payer)),
  ).toHaveLength(0);
});
it.each([
  ['month', 2999],
  ['year', 28790],
] as const)(
  'reserves and replays the %s checkout without granting from a hosted session',
  async (interval, amountMinorUnits) => {
    const test = await fixture(interval);
    const merchant = {
      id: 'merch_synthetic',
      oxy_app_id: 'app_fixture',
      environment: 'production',
    };
    const peable = nativePeable({ merchant, livemode: true });
    const price = peable.price({ unitAmount: amountMinorUnits, interval });
    test.catalogue.prices[0].priceId = price.id;
    const provider = createPeablePersonalCheckoutProvider(peable.client, {
      merchantId: merchant.id,
      applicationId: merchant.oxy_app_id,
      namespace: { mode: 'live', environment: 'production' },
      returnUrl: 'https://accounts.example.invalid/payments',
      offers: [
        {
          offerId: test.request.offerId,
          offerVersion: 1,
          priceId: price.id,
          amountMinorUnits,
          currency: 'USD',
          interval,
          trial: 'none',
        },
      ],
    });
    const createSession = jest.spyOn(peable.client.checkout.sessions, 'create');
    const retrieveSession = jest.spyOn(peable.client.checkout.sessions, 'retrieve');
    const dependencies = { catalogue: test.catalogue, provider };
    const first = await startPersonalPlanCheckout(test.payer, test.request, dependencies);
    expect(first.state).toBe('pending');
    expect(await startPersonalPlanCheckout(test.payer, test.request, dependencies)).toEqual(first);
    expect(createSession).toHaveBeenCalledTimes(1);
    // A saved URL is exposed only after the session is re-read for its customer.
    retrieveSession.mockRejectedValueOnce(new Error('Peable unavailable'));
    await expect(startPersonalPlanCheckout(test.payer, test.request, dependencies)).rejects.toThrow(
      'Peable unavailable',
    );
    const held = await getDb()
      .select()
      .from(personalPlanCheckoutIntents)
      .where(eq(personalPlanCheckoutIntents.subjectAccountId, test.payer));
    expect(held).toHaveLength(1);
    expect(held[0].state).toBe('pending');
    await expect(
      startPersonalPlanCheckout(
        test.payer,
        { ...test.request, idempotencyKey: randomUUID() },
        dependencies,
      ),
    ).rejects.toThrow('already pending');
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(
      await getDb()
        .select()
        .from(accessGrants)
        .where(eq(accessGrants.beneficiaryAccountId, test.payer)),
    ).toHaveLength(0);
  },
);
it('selects exact server price, replays one intent and blocks changed payload/new duplicate', async () => {
  const f = await fixture();
  const deps = { catalogue: f.catalogue, provider: f.provider };
  const [first, second] = await Promise.all([
    startPersonalPlanCheckout(f.payer, f.request, deps),
    startPersonalPlanCheckout(f.payer, f.request, deps),
  ]);
  expect(first).toEqual(second);
  expect(first.state).toBe('pending');
  expect(f.create.mock.calls[0][0]).toMatchObject({
    amountMinorUnits: 2999,
    currency: 'usd',
    priceId: 'price_synthetic',
    subjectAccountId: f.payer,
  });
  expect(
    await getDb().select().from(accessGrants).where(eq(accessGrants.beneficiaryAccountId, f.payer)),
  ).toHaveLength(0);
  await expect(
    startPersonalPlanCheckout(f.payer, { ...f.request, idempotencyKey: randomUUID() }, deps),
  ).rejects.toThrow('already pending');
  const changed = structuredClone(f.catalogue);
  changed.prices[0].amountMinorUnits = 8;
  expect(
    await startPersonalPlanCheckout(f.payer, f.request, { ...deps, catalogue: changed }),
  ).toEqual(first);
  expect(
    await startPersonalPlanCheckout(f.payer, f.request, {
      ...deps,
      catalogue: EMPTY_PRODUCT_BILLING_CATALOGUE,
    }),
  ).toEqual(first);
  await expect(startPersonalPlanCheckout(f.owner, f.request, deps)).rejects.toMatchObject({
    statusCode: 403,
  });
});
it('fulfills only on exact normalized paid evidence, and replay preserves one grant set', async () => {
  const f = await fixture();
  const deps = { catalogue: f.catalogue, provider: f.provider };
  const checkout = await startPersonalPlanCheckout(f.payer, f.request, deps);
  if (checkout.state !== 'pending') throw new Error('Expected synthetic pending checkout');
  const raw = f.input();
  const { id: _id, ...subscription } = raw.source;
  const input = {
    checkoutIntentId: checkout.intentId,
    binding: { ...f.providerBinding, providerAccountRef: 'merch_synthetic' },
    subscription: {
      ...subscription,
      provider: 'peable' as const,
      beneficiaryAccountId: f.payer,
      payerAccountId: f.payer,
    },
    offer: { offerId: f.offers[0].id, offerVersion: 1, origin: 'bundle' as const },
    paidLine: {
      invoiceId: `in_${randomUUID()}`,
      lineId: `il_${randomUUID()}`,
      priceId: 'price_synthetic',
      quantity: 1 as const,
      period: f.period,
    },
    event: { id: `evt_${randomUUID()}`, createdAt: f.now.toISOString() },
    providerObservedAt: f.now,
  };
  await recordProductProviderPeriod(input);
  await recordProductProviderPeriod(input);
  const [fulfilledIntent] = await getDb()
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.id, checkout.intentId));
  expect(fulfilledIntent.initialInvoiceId).toBe(input.paidLine.invoiceId);
  await expect(
    recordProductProviderPeriod({
      ...input,
      paidLine: {
        ...input.paidLine,
        invoiceId: `in_${randomUUID()}`,
        lineId: `il_${randomUUID()}`,
      },
      event: { ...input.event, id: `evt_${randomUUID()}` },
    }),
  ).rejects.toThrow('checkout attribution differs');
  await expect(
    recordProductProviderPeriod({ ...input, checkoutIntentId: randomUUID() }),
  ).rejects.toThrow();
  expect(await startPersonalPlanCheckout(f.payer, f.request, deps)).toEqual({
    state: 'fulfilled',
    intentId: checkout.intentId,
  });
  expect(
    await getDb().select().from(accessGrants).where(eq(accessGrants.beneficiaryAccountId, f.payer)),
  ).toHaveLength(2);
  await expect(
    startPersonalPlanCheckout(f.payer, { ...f.request, idempotencyKey: randomUUID() }, deps),
  ).rejects.toThrow('already exists');
});
it('keeps an ambiguous/expired price unavailable and forbids extra client-controlled pricing', async () => {
  const f = await fixture();
  f.catalogue.prices[0].validUntil = '2026-01-02T00:00:00.000Z';
  expect(
    await startPersonalPlanCheckout(f.payer, f.request, {
      catalogue: f.catalogue,
      provider: f.provider,
    }),
  ).toEqual({ state: 'unconfigured', reason: 'price_unconfigured' });
  await expect(
    startPersonalPlanCheckout(f.payer, { ...f.request, amountMinorUnits: 1 } as typeof f.request, {
      catalogue: f.catalogue,
    }),
  ).rejects.toThrow();
});

it('releases only exact trusted terminal sessions and keeps the original retry closed', async () => {
  const f = await fixture();
  const deps = { catalogue: f.catalogue, provider: f.provider };
  const checkout = await startPersonalPlanCheckout(f.payer, f.request, deps);
  if (checkout.state !== 'pending') throw new Error('Expected pending');
  const observation = {
    intentId: checkout.intentId,
    subjectAccountId: f.payer,
    mode: 'live',
    environment: 'production',
    providerAccountRef: 'merch_synthetic',
    providerSessionId: `synthetic_${checkout.intentId}`,
    reason: 'expired' as const,
  };
  await expect(
    closePersonalPlanCheckoutFromProvider({ ...observation, providerSessionId: 'wrong' }),
  ).rejects.toThrow();
  await closePersonalPlanCheckoutFromProvider(observation);
  await closePersonalPlanCheckoutFromProvider(observation);
  expect(await startPersonalPlanCheckout(f.payer, f.request, deps)).toEqual({
    state: 'closed',
    intentId: checkout.intentId,
  });
  expect(
    (await startPersonalPlanCheckout(f.payer, { ...f.request, idempotencyKey: randomUUID() }, deps))
      .state,
  ).toBe('pending');
});

it('requires provider mapping to match approved display amount/currency and requests monthly with no trial', async () => {
  const f = await fixture();
  f.catalogue.prices[0].amountMinorUnits = 7;
  f.catalogue.personalPlans[0].price = {
    amountMinorUnits: 2999,
    currency: 'USD',
    interval: 'month',
    trial: 'none',
    taxTreatment: 'inclusive',
    merchantTotal: 'final',
  };
  const deps = { catalogue: f.catalogue, provider: f.provider };
  expect(await startPersonalPlanCheckout(f.payer, f.request, deps)).toEqual({
    state: 'unconfigured',
    reason: 'price_unconfigured',
  });
  expect(f.create).not.toHaveBeenCalled();
  f.catalogue.prices[0].amountMinorUnits = 2999;
  f.catalogue.prices[0].currency = 'eur';
  expect(await startPersonalPlanCheckout(f.payer, f.request, deps)).toEqual({
    state: 'unconfigured',
    reason: 'price_unconfigured',
  });
  expect(f.create).not.toHaveBeenCalled();
  f.catalogue.prices[0].currency = 'usd';
  expect((await startPersonalPlanCheckout(f.payer, f.request, deps)).state).toBe('pending');
  expect(f.create.mock.calls[0][0]).toMatchObject({
    amountMinorUnits: 2999,
    currency: 'usd',
    interval: 'month',
    trial: 'none',
  });
});

it('replays a reserved intent with its frozen typed price after the catalogue changes', async () => {
  const f = await fixture();
  const failing: PersonalCheckoutProvider = {
    kind: 'synthetic',
    create: jest.fn(async () => {
      throw new Error('provider unavailable');
    }),
  };
  await expect(
    startPersonalPlanCheckout(f.payer, f.request, { catalogue: f.catalogue, provider: failing }),
  ).rejects.toThrow('provider unavailable');
  const [reserved] = await getDb()
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.subjectAccountId, f.payer));
  expect(reserved).toMatchObject({
    state: 'reserved',
    priceId: 'price_synthetic',
    priceProvider: 'peable',
    priceKind: 'oxy_one',
    offerKind: 'bundle',
    currency: 'usd',
    amountMinorUnits: 2999,
    priceValidFrom: new Date('2026-01-01T00:00:00.000Z'),
    priceValidUntil: null,
  });
  const changed = structuredClone(f.catalogue);
  changed.prices[0].amountMinorUnits = 8;
  changed.prices[0].priceId = 'price_replaced';
  expect(
    (
      await startPersonalPlanCheckout(f.payer, f.request, {
        catalogue: changed,
        provider: f.provider,
      })
    ).state,
  ).toBe('pending');
  expect(f.create.mock.calls[0][0]).toMatchObject({
    intentId: reserved.id,
    amountMinorUnits: 2999,
    currency: 'usd',
    priceId: 'price_synthetic',
  });
});

it('binds a checkout to a registered bundle offer version at the database', async () => {
  const f = await fixture();
  const row = {
    id: randomUUID(),
    subjectAccountId: f.payer,
    mode: 'live',
    environment: 'production',
    idempotencyHash: randomUUID(),
    requestHash: randomUUID(),
    offerId: f.offers[0].id,
    offerVersion: 99,
    offerKind: 'bundle' as const,
    providerAccountRef: 'merch_synthetic',
    priceId: 'price_synthetic',
    priceProvider: 'peable' as const,
    priceKind: 'oxy_one' as const,
    currency: 'usd',
    amountMinorUnits: 2999,
    priceValidFrom: new Date(),
    state: 'reserved' as const,
  };
  await expect(getDb().insert(personalPlanCheckoutIntents).values(row)).rejects.toThrow();
  await expect(
    getDb()
      .insert(personalPlanCheckoutIntents)
      .values({
        ...row,
        offerVersion: 1,
        fulfilledSourceId: `access_source_${randomUUID()}`,
        state: 'fulfilled',
      }),
  ).rejects.toThrow();
});

function authority(
  input: Parameters<PersonalCheckoutProvider['create']>[0],
  id: string,
): PersonalCheckoutSnapshot {
  return {
    applicationId: 'app_fixture',
    returnUrl: 'https://example.invalid/return',
    merchantId: input.providerAccountRef,
    subjectAccountId: input.subjectAccountId,
    customerId: `cus_${id}`,
    offerId: input.offerId,
    offerVersion: input.offerVersion,
    priceId: input.priceId,
    mode: input.mode,
    environment: input.environment,
  };
}
it('freezes the winning prepared binding before concurrent dispatch and restart after lost response', async () => {
  const f = await fixture();
  let release!: () => void;
  const both = new Promise<void>((resolve) => {
    release = resolve;
  });
  let preparations = 0;
  const prepare = jest.fn(async (input: Parameters<PersonalCheckoutProvider['create']>[0]) => {
    const selected = authority(input, `winner${++preparations}`);
    if (preparations === 2) release();
    await both;
    return selected;
  });
  const dispatched: string[] = [];
  const create = jest.fn(async (input: Parameters<PersonalCheckoutProvider['create']>[0]) => {
    const [stored] = await getDb()
      .select()
      .from(personalPlanCheckoutIntents)
      .where(eq(personalPlanCheckoutIntents.id, input.intentId));
    if (!stored.customerRef || !input.snapshot) throw new Error('Missing stored authority');
    expect(personalCheckoutSnapshotFromIntent(stored)).toEqual(input.snapshot);
    dispatched.push(input.snapshot.customerId);
    throw new Error('response lost');
  });
  const provider: PersonalCheckoutProvider = { kind: 'synthetic', prepare, create };
  const result = await Promise.allSettled([
    startPersonalPlanCheckout(f.payer, f.request, { catalogue: f.catalogue, provider }),
    startPersonalPlanCheckout(f.payer, f.request, { catalogue: f.catalogue, provider }),
  ]);
  expect(result.every((r) => r.status === 'rejected')).toBe(true);
  expect(preparations).toBe(2);
  expect(new Set(dispatched).size).toBe(1);
  const [stored] = await getDb()
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.subjectAccountId, f.payer));
  const replayCreate = jest.fn(async (input: Parameters<PersonalCheckoutProvider['create']>[0]) => {
    expect(input.idempotencyKey).toBe(`personal-checkout:${stored.id}`);
    if (!input.snapshot) throw new Error('Missing replay snapshot');
    expect(input.snapshot.customerId).toBe(dispatched[0]);
    return {
      sessionId: 'cs_recovered',
      checkoutUrl: 'https://checkout.invalid/recovered',
      expiresAt: '2099-01-01T00:00:00.000Z',
    };
  });
  expect(
    (
      await resumePersonalPlanCheckout(stored.id, {
        provider: { ...provider, create: replayCreate },
      })
    ).state,
  ).toBe('pending');
  expect(prepare).toHaveBeenCalledTimes(2);
});
it('replays the frozen binding with the same replay key after a lost response', async () => {
  const f = await fixture();
  const prepare = jest.fn(async (input: Parameters<PersonalCheckoutProvider['create']>[0]) =>
    authority(input, 'frozen'),
  );
  const create = jest.fn(async (_input: Parameters<PersonalCheckoutProvider['create']>[0]) => {
    throw new Error('lost');
  });
  const provider: PersonalCheckoutProvider = { kind: 'synthetic', prepare, create };
  await expect(
    startPersonalPlanCheckout(f.payer, f.request, { catalogue: f.catalogue, provider }),
  ).rejects.toThrow('lost');
  const [intent] = await getDb()
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.subjectAccountId, f.payer));
  await expect(resumePersonalPlanCheckout(intent.id, { provider })).rejects.toThrow('lost');
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[1][0].idempotencyKey).toBe(create.mock.calls[0][0].idempotencyKey);
  expect(create.mock.calls[1][0].snapshot).toEqual(create.mock.calls[0][0].snapshot);
});

it('rejects prepared authority for another subject without storing or dispatching it', async () => {
  const f = await fixture();
  const create = jest.fn(f.provider.create);
  const provider: PersonalCheckoutProvider = {
    kind: 'synthetic',
    create,
    prepare: async (input) => ({ ...authority(input, 'foreign'), subjectAccountId: f.owner }),
  };
  await expect(
    startPersonalPlanCheckout(f.payer, f.request, { catalogue: f.catalogue, provider }),
  ).rejects.toThrow('authority differs');
  expect(create).not.toHaveBeenCalled();
  const [intent] = await getDb()
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.subjectAccountId, f.payer));
  expect(intent.customerRef).toBeNull();
  expect(intent.state).toBe('reserved');
});

it('round-trips the frozen binding through PostgreSQL and refuses a partial one', async () => {
  const f = await fixture();
  let prepared: PersonalCheckoutSnapshot | undefined;
  const provider: PersonalCheckoutProvider = {
    kind: 'synthetic',
    async prepare(input) {
      prepared = authority(input, 'roundtrip');
      return prepared;
    },
    create: f.provider.create,
  };
  await startPersonalPlanCheckout(f.payer, f.request, { catalogue: f.catalogue, provider });
  const [stored] = await getDb()
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.subjectAccountId, f.payer));
  expect(personalCheckoutSnapshotFromIntent(stored)).toEqual(prepared);
  await expect(
    getDb()
      .update(personalPlanCheckoutIntents)
      .set({ returnUrl: null })
      .where(eq(personalPlanCheckoutIntents.id, stored.id)),
  ).rejects.toThrow();
});

it('reserves only the explicitly published individual product and keeps its price and origin', async () => {
  const f = await fixture();
  const offer = f.offers[1];
  const productId = f.products[0].id;
  const price = {
    currency: 'USD' as const,
    amountMinorUnits: 1999,
    interval: 'month' as const,
    trial: 'none' as const,
    taxTreatment: 'inclusive' as const,
    merchantTotal: 'final' as const,
  };
  f.catalogue.productPlans = [
    { productId, offerId: offer.id, offerVersion: 1, displayName: 'Declared product', price },
  ];
  f.catalogue.prices = [
    {
      ...f.catalogue.prices[0],
      offerId: offer.id,
      offerKind: 'individual',
      kind: 'existing_product',
      amountMinorUnits: price.amountMinorUnits,
    },
  ];
  const request = { ...f.request, productId, offerId: offer.id };
  expect(
    await startProductPlanCheckout(
      f.payer,
      { ...request, productId: f.products[1].id },
      { catalogue: f.catalogue, provider: f.provider },
    ),
  ).toMatchObject({ state: 'unconfigured' });
  const [one, replay] = await Promise.all(
    [1, 2].map(() =>
      startProductPlanCheckout(f.payer, request, { catalogue: f.catalogue, provider: f.provider }),
    ),
  );
  expect(one).toEqual(replay);
  expect(one.state).toBe('pending');
  const [intent] = await getDb()
    .select()
    .from(personalPlanCheckoutIntents)
    .where(eq(personalPlanCheckoutIntents.subjectAccountId, f.payer));
  expect(intent).toMatchObject({
    offerKind: 'individual',
    priceKind: 'existing_product',
    amountMinorUnits: 1999,
  });
  expect(
    await getDb().select().from(accessGrants).where(eq(accessGrants.beneficiaryAccountId, f.payer)),
  ).toHaveLength(0);
  await expect(
    startPersonalPlanCheckout(
      f.payer,
      { ...f.request, offerId: offer.id },
      { catalogue: f.catalogue, provider: f.provider },
    ),
  ).rejects.toThrow('kind');
});

it('does not admit a different Oxy One price through the generic provider', async () => {
  const f = await fixture();
  f.catalogue.prices[0].amountMinorUnits = 3000;
  await expect(
    startPersonalPlanCheckout(f.payer, f.request, { catalogue: f.catalogue, provider: f.provider }),
  ).resolves.toEqual({ state: 'unconfigured', reason: 'price_unconfigured' });
  expect(f.create).not.toHaveBeenCalled();
});

it('rejects a declared GB country with 403 before any Checkout Session', async () => {
  const f = await fixture();
  await expect(
    startPersonalPlanCheckout(
      f.payer,
      { ...f.request, country: 'GB' },
      { catalogue: f.catalogue, provider: f.provider },
    ),
  ).rejects.toMatchObject({ statusCode: 403, code: 'PURCHASES_UNAVAILABLE_IN_COUNTRY' });
  expect(f.create).not.toHaveBeenCalled();
  // Without country -> unchanged (backwards compatible)
  await expect(
    startPersonalPlanCheckout(
      f.payer,
      { ...f.request, country: undefined },
      { catalogue: f.catalogue, provider: f.provider },
    ),
  ).resolves.toMatchObject({ state: 'pending' });
  // JE is allowed
  await expect(
    startPersonalPlanCheckout(
      f.payer,
      { ...f.request, country: 'JE' },
      { catalogue: f.catalogue, provider: f.provider },
    ),
  ).resolves.toMatchObject({ state: 'pending' });
});
