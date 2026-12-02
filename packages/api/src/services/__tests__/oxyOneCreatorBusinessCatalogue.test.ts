import { getOnePlanDefinitions } from '@oxy.so/contracts';
import { isOneOfferPurchasable, oneAudienceOfOffer } from '../oxyOneAudienceGate';
import { oxyOneCreatorBusinessCatalogue } from '../oxyOneCreatorBusinessCatalogue';
import { plannedPeablePlans } from '../peableCatalogueSync.service';
import { readPersonalPlanCatalogue } from '../personalPlanCatalogue';
import { startPersonalPlanCheckout } from '../personalPlanCheckout.service';
import {
  EMPTY_PRODUCT_BILLING_CATALOGUE,
  productBillingCatalogueSchema,
} from '../productBillingCatalogue.service';

const owner = '0'.repeat(24);
const application = '1'.repeat(24);

function catalogue() {
  const { offers, personalPlans } = oxyOneCreatorBusinessCatalogue();
  const products = [
    ...new Set(offers.flatMap((offer) => offer.benefits.map((benefit) => benefit.productId))),
  ].map((id) => ({ schemaVersion: 1, id, ownerAccountId: owner, applicationId: application }));
  return productBillingCatalogueSchema.parse({
    ...EMPTY_PRODUCT_BILLING_CATALOGUE,
    products,
    offers,
    personalPlans,
  });
}

const FLAGS = ['BILLING_ONE_CREATOR_CHECKOUT_ENABLED', 'BILLING_ONE_BUSINESS_CHECKOUT_ENABLED'];
const saved = Object.fromEntries(FLAGS.map((name) => [name, process.env[name]]));
beforeEach(() => {
  for (const name of FLAGS) delete process.env[name];
});
afterAll(() => {
  for (const name of FLAGS)
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
});

describe('Creator and Business catalogue offers', () => {
  test('are a valid billing catalogue: one monthly and one annual offer per paid plan', () => {
    const parsed = catalogue();
    expect(parsed.personalPlans).toHaveLength(16);
    expect(parsed.personalPlans.filter((plan) => plan.audience === 'creator')).toHaveLength(8);
    expect(parsed.personalPlans.filter((plan) => plan.audience === 'business')).toHaveLength(8);
    expect(new Set(parsed.offers.map((offer) => offer.id)).size).toBe(16);
  });

  test('price every offer exactly as the plan definition does, tax inclusive, in USD', () => {
    const prices = new Map(
      catalogue().personalPlans.map((plan) => [plan.offerId, plan.price] as const),
    );
    for (const audience of ['creator', 'business'] as const)
      for (const plan of getOnePlanDefinitions(audience)) {
        const id = `oxy_one_${audience}_${plan.name.toLowerCase()}`;
        expect(prices.get(`${id}_monthly`)).toMatchObject({
          currency: 'USD',
          amountMinorUnits: plan.monthlyPrice,
          interval: 'month',
          taxTreatment: 'inclusive',
        });
        expect(prices.get(`${id}_annual`)).toMatchObject({
          currency: 'USD',
          amountMinorUnits: plan.annualPrice,
          interval: 'year',
        });
      }
  });

  test('only Business offers carry the Boost allowance capability', () => {
    for (const offer of catalogue().offers) {
      const grant = offer.benefits.some(
        (benefit) =>
          benefit.kind === 'capability' &&
          benefit.productId === 'mention' &&
          benefit.key === 'business_boost_grant',
      );
      expect(grant).toBe(offer.id.startsWith('oxy_one_business_'));
    }
  });

  test('flow into the Peable catalogue sync with their cadence', () => {
    const planned = plannedPeablePlans(catalogue());
    const business = planned.find((plan) => plan.offerId === 'oxy_one_business_pro_annual');
    expect(business).toMatchObject({
      amountMinorUnits: 95990,
      interval: 'year',
      currency: 'USD',
      offerKind: 'bundle',
      kind: 'oxy_one',
    });
    expect(business?.features.map((feature) => feature.lookupKey)).toContain(
      'mention:business_boost_grant',
    );
  });
});

describe('Creator and Business are not purchasable', () => {
  test('the gate is closed unless the audience flag is exactly "true"', () => {
    expect(oneAudienceOfOffer('oxy_one_business_pro_monthly')).toBe('business');
    expect(oneAudienceOfOffer('oxy_one_personal_go_monthly')).toBeUndefined();
    for (const value of [undefined, '', 'false', '1', 'TRUE', 'yes'])
      for (const offerId of ['oxy_one_business_go_annual', 'oxy_one_creator_max_monthly']) {
        if (value === undefined) delete process.env.BILLING_ONE_BUSINESS_CHECKOUT_ENABLED;
        else process.env.BILLING_ONE_BUSINESS_CHECKOUT_ENABLED = value;
        process.env.BILLING_ONE_CREATOR_CHECKOUT_ENABLED = value ?? '';
        expect(isOneOfferPurchasable(offerId)).toBe(false);
      }
    expect(isOneOfferPurchasable('oxy_one_personal_go_monthly')).toBe(true);
    expect(isOneOfferPurchasable('mention_plus_monthly')).toBe(true);
    process.env.BILLING_ONE_BUSINESS_CHECKOUT_ENABLED = 'true';
    expect(isOneOfferPurchasable('oxy_one_business_go_annual')).toBe(true);
    expect(isOneOfferPurchasable('oxy_one_creator_max_monthly')).toBe(false);
  });

  test('the public catalogue lists the plans as not purchasable and never advertises a purchase', () => {
    const answer = readPersonalPlanCatalogue(catalogue(), true);
    expect(answer.purchase).toBe('unavailable');
    expect(answer.plans).toHaveLength(16);
    expect(answer.plans.every((plan) => plan.purchasable === false)).toBe(true);
    process.env.BILLING_ONE_BUSINESS_CHECKOUT_ENABLED = 'true';
    const opened = readPersonalPlanCatalogue(catalogue(), true);
    expect(opened.purchase).toBe('available');
    expect(opened.plans.filter((plan) => plan.purchasable !== false)).toHaveLength(8);
  });

  test('the checkout refuses their offers even with a provider and a published price', async () => {
    const subject = '2'.repeat(24);
    const provider = { kind: 'peable' } as never;
    for (const offerId of ['oxy_one_business_pro_monthly', 'oxy_one_creator_go_annual'])
      await expect(
        startPersonalPlanCheckout(
          subject,
          {
            expectedSubjectAccountId: subject,
            offerId,
            offerVersion: 1,
            idempotencyKey: 'checkout-key-0001',
          },
          { catalogue: catalogue(), provider },
        ),
      ).resolves.toEqual({ state: 'unconfigured', reason: 'offer_unconfigured' });
  });
});
