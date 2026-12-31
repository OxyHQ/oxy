import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  productBillingCatalogueSchema,
  EMPTY_PRODUCT_BILLING_CATALOGUE,
  loadProductBillingCatalogue,
} from '../productBillingCatalogue.service';
import { oxyOnePersonalCatalogue, readPersonalPlanCatalogue } from '../personalPlanCatalogue';
import { personalPlanCatalogueCheck } from '@oxy.so/contracts/client';

function fixture() {
  return productBillingCatalogueSchema.parse({
    ...EMPTY_PRODUCT_BILLING_CATALOGUE,
    products: [{ schemaVersion: 1, id: 'storage', ownerAccountId: 'owner', applicationId: 'app' }],
    offers: [
      {
        schemaVersion: 1,
        id: 'personal',
        version: 2,
        kind: 'bundle',
        benefits: [
          {
            kind: 'quota',
            productId: 'storage',
            key: 'bytes',
            unit: 'byte',
            included: 123,
            combination: 'maximum',
          },
        ],
      },
    ],
    personalPlans: [
      {
        offerId: 'personal',
        offerVersion: 2,
        displayName: 'Fixture personal bundle',
        audience: 'personal',
        kind: 'oxy_one',
        benefitNames: ['Fixture storage'],
      },
    ],
  });
}
it('has no purchasable default, price, owner or provider details', () => {
  expect(readPersonalPlanCatalogue(EMPTY_PRODUCT_BILLING_CATALOGUE)).toEqual({
    schemaVersion: 1,
    state: 'unconfigured',
    purchase: 'unavailable',
    plans: [],
  });
  const answer = readPersonalPlanCatalogue(fixture());
  expect(answer.plans[0].benefits[0].benefit).toMatchObject({ included: 123 });
  expect(JSON.stringify(answer)).not.toMatch(
    /ownerAccountId|applicationId|priceId|amountMinorUnits|provider/,
  );
  expect(answer.purchase).toBe('unavailable');
});

it('loads the compressed SSM catalogue with the same validation as plain JSON', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oxy-catalogue-'));
  const path = join(dir, 'catalogue');
  const previous = process.env.BILLING_PRODUCT_CATALOGUE_FILE;
  const catalogue = fixture();
  try {
    await writeFile(path, `gzip:${gzipSync(JSON.stringify(catalogue)).toString('base64')}`);
    process.env.BILLING_PRODUCT_CATALOGUE_FILE = path;
    await expect(loadProductBillingCatalogue()).resolves.toEqual(catalogue);
  } finally {
    if (previous === undefined) delete process.env.BILLING_PRODUCT_CATALOGUE_FILE;
    else process.env.BILLING_PRODUCT_CATALOGUE_FILE = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
it('requires explicit publication, never infers it from registered bundles', () => {
  const value = fixture();
  value.personalPlans = [];
  expect(readPersonalPlanCatalogue(value).plans).toEqual([]);
});
it('fails closed for wrong versions, duplicate publication and API credit benefits', () => {
  const value = fixture();
  value.personalPlans[0].offerVersion = 1;
  expect(() => productBillingCatalogueSchema.parse(value)).toThrow();
  const duplicate = fixture();
  duplicate.personalPlans.push(duplicate.personalPlans[0]);
  expect(() => productBillingCatalogueSchema.parse(duplicate)).toThrow();
  const credits = fixture();
  credits.offers[0].benefits[0] = {
    kind: 'quota',
    productId: 'storage',
    key: 'api_credits',
    unit: 'api_credit',
    included: 123,
    combination: 'sum',
  };
  expect(() => productBillingCatalogueSchema.parse(credits)).toThrow();
});

it('publishes approved monthly price independently of provider readiness', () => {
  const catalogue = fixture();
  catalogue.personalPlans[0].price = {
    amountMinorUnits: 2999,
    currency: 'USD',
    interval: 'month',
    trial: 'none',
    taxTreatment: 'inclusive',
    merchantTotal: 'final',
  };
  const answer = readPersonalPlanCatalogue(catalogue);
  expect(answer.plans[0].price).toEqual({
    amountMinorUnits: 2999,
    currency: 'USD',
    interval: 'month',
    trial: 'none',
    taxTreatment: 'inclusive',
    merchantTotal: 'final',
  });
  expect(answer.purchase).toBe('unavailable');
  expect(catalogue.prices).toEqual([]);
  expect(JSON.stringify(answer)).not.toMatch(/priceId|providerAccount|stripe/);
});

it('publishes both tax-inclusive cadences, with a price-free Free plan and no provider details', () => {
  const publication = oxyOnePersonalCatalogue();
  const productIds = new Set(
    publication.offers.flatMap((offer) => offer.benefits.map((benefit) => benefit.productId)),
  );
  const catalogue = productBillingCatalogueSchema.parse({
    ...EMPTY_PRODUCT_BILLING_CATALOGUE,
    ...publication,
    products: [...productIds].map((id) => ({
      schemaVersion: 1,
      id,
      ownerAccountId: 'owner',
      applicationId: 'app',
    })),
  });
  const answer = readPersonalPlanCatalogue(catalogue);
  expect(personalPlanCatalogueCheck(answer, [])).toEqual({ ok: true, value: answer });
  expect(answer.purchase).toBe('unavailable');
  expect(answer.plans[0]).toMatchObject({ offerId: 'oxy_one_personal_free' });
  expect(answer.plans[0].price).toBeUndefined();
  expect(
    answer.plans
      .slice(1)
      .map(({ price }) => [price?.amountMinorUnits, price?.interval, price?.taxTreatment]),
  ).toEqual([
    [1500, 'month', 'inclusive'],
    [14400, 'year', 'inclusive'],
    [2999, 'month', 'inclusive'],
    [28790, 'year', 'inclusive'],
    [9900, 'month', 'inclusive'],
    [95040, 'year', 'inclusive'],
    [40000, 'month', 'inclusive'],
    [384000, 'year', 'inclusive'],
  ]);
  expect(JSON.stringify(answer)).not.toMatch(/priceId|providerAccount/);
});

describe('Oxy One Personal credits: v2 on sale, v1 retired but kept', () => {
  const creditsOf = (offer: { benefits: readonly { key: string; included?: number }[] }) =>
    offer.benefits.find((benefit) => benefit.key === 'monthly_credits')?.included;
  const publication = oxyOnePersonalCatalogue();
  const offerOf = (id: string, version: number) => {
    const offer = publication.offers.find((value) => value.id === id && value.version === version);
    if (!offer) throw new Error(`Expected ${id}@${version}`);
    return offer;
  };

  it('sells Go, Pro and Max at v2 with the credits of the plan definition', () => {
    const sold = publication.personalPlans.filter((plan) => /go|pro|max/.test(plan.offerId));
    expect(sold.map((plan) => plan.offerVersion)).toEqual([2, 2, 2, 2, 2, 2]);
    expect(sold.map((plan) => creditsOf(offerOf(plan.offerId, plan.offerVersion)))).toEqual([
      4000, 4000, 10000, 10000, 50000, 50000,
    ]);
    expect(
      sold.map((plan) => plan.benefitNames.filter((name) => /monthly credits$/.test(name))),
    ).toEqual([
      ['4000 monthly credits'],
      ['4000 monthly credits'],
      ['10000 monthly credits'],
      ['10000 monthly credits'],
      ['50000 monthly credits'],
      ['50000 monthly credits'],
    ]);
  });

  it('keeps v1 registered with its old credits, never listed or sold', () => {
    const retired = publication.offers.filter(
      (offer) => offer.version === 1 && /go|pro|max/.test(offer.id),
    );
    expect(retired.map((offer) => [offer.id, creditsOf(offer)])).toEqual([
      ['oxy_one_personal_go_monthly', 5000],
      ['oxy_one_personal_go_annual', 5000],
      ['oxy_one_personal_pro_monthly', 13000],
      ['oxy_one_personal_pro_annual', 13000],
      ['oxy_one_personal_max_monthly', 63000],
      ['oxy_one_personal_max_annual', 63000],
    ]);
    for (const offer of retired)
      expect(
        publication.personalPlans.some(
          (plan) => plan.offerId === offer.id && plan.offerVersion === 1,
        ),
      ).toBe(false);
  });

  it('differs between v1 and v2 in the monthly credits alone; Free and Ultra stay at v1', () => {
    for (const offer of publication.offers.filter((value) => value.version === 2)) {
      const old = offerOf(offer.id, 1);
      const rest = (value: typeof offer) =>
        value.benefits.filter((benefit) => benefit.key !== 'monthly_credits');
      expect(rest(old)).toEqual(rest(offer));
      expect(creditsOf(old)).not.toEqual(creditsOf(offer));
    }
    expect(
      publication.personalPlans
        .filter((plan) => /free|ultra/.test(plan.offerId))
        .map((plan) => plan.offerVersion),
    ).toEqual([1, 1, 1]);
  });
});
