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
