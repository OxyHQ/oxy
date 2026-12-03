import {
  getOnePlans,
  onePlanQuote,
  OXY_ONE_FAMILY_MEMBERS,
  OXY_ONE_APP_SUBSCRIPTIONS,
  OXY_ONE_PERSONAL_BENEFITS,
} from '../one';
import { productBenefitSchema } from '../access';

describe('approved Oxy One terms from website /one', () => {
  test.each([
    ['personal', 'individual', [0, 1500, 2999, 9900, 40000]],
    ['personal', 'family', [2500, 4900, 16900, 59900]],
    ['creator', 'individual', [2900, 6900, 14900, 49900]],
    ['business', 'individual', [3900, 9999, 19900, 59900]],
  ] as const)('%s/%s keeps approved monthly minor units', (audience, mode, amounts) => {
    expect(getOnePlans(audience, mode).map((plan) => plan.monthlyPrice)).toEqual(amounts);
  });
  test('annual amounts round each billable line; displayed monthly amount is not recharged', () => {
    const pro = getOnePlans('personal').find((plan) => plan.name === 'Pro');
    if (!pro) throw new Error('Expected published Pro plan');
    expect(onePlanQuote(pro, 'annual', undefined)).toMatchObject({
      totalAnnual: 28790,
      totalMonthly: 2399,
      monthlyCredits: 13000,
    });
  });
  test.each([
    ['go', 5000, 20, 5],
    ['pro', 13000, 100, 10],
    ['max', 63000, 500, 15],
    ['ultra', 200000, 2000, 20],
  ] as const)('%s specifies the paid ledger benefits', (tier, credits, storage, discount) => {
    const benefits = OXY_ONE_PERSONAL_BENEFITS[tier].map(({ displayName, ...benefit }) =>
      productBenefitSchema.parse(benefit),
    );
    const capability = (productId: string, key: string) => ({ kind: 'capability', productId, key });
    expect(benefits).toEqual(
      expect.arrayContaining([
        capability('oxy_one', tier),
        capability('alia', tier),
        capability('mention', 'plus'),
        capability('homiio', 'plus'),
        capability('noted', 'plus_storage'),
        expect.objectContaining({ productId: 'alia', key: 'monthly_credits', included: credits }),
        expect.objectContaining({
          productId: 'oxy_one',
          key: 'storage_bytes',
          included: storage * 1_000_000_000,
        }),
        expect.objectContaining({
          productId: 'oxy_one',
          key: 'credit_pack_discount',
          included: discount,
        }),
      ]),
    );
    for (const productId of ['inbox', 'clarity']) {
      expect(
        benefits.some((benefit) => benefit.productId === productId && benefit.key === 'plus'),
      ).toBe(tier !== 'go');
    }
    expect(benefits.some((benefit) => benefit.productId === 'mercaria')).toBe(false);
    // Mention retired its Plus themes before One went on sale (Mention#2512).
    expect(
      benefits.filter((benefit) => benefit.productId === 'mention').map((benefit) => benefit.key),
    ).toEqual(['plus']);
  });
  test('family allowance is shared, never multiplied by its six members', () => {
    expect(OXY_ONE_FAMILY_MEMBERS).toBe(6);
    const pro = getOnePlans('personal', 'family').find((plan) => plan.name === 'Pro');
    if (!pro) throw new Error('Expected published Pro plan');
    expect(onePlanQuote(pro, 'monthly', 6)).toMatchObject({
      totalMonthly: 4900,
      storageGB: 200,
      monthlyCredits: 20000,
    });
  });
  test('business adds per-seat price, storage and credits', () => {
    const pro = getOnePlans('business').find((plan) => plan.name === 'Pro');
    if (!pro) throw new Error('Expected published Pro plan');
    expect(onePlanQuote(pro, 'monthly', 3)).toMatchObject({
      totalMonthly: 15699,
      storageGB: 130,
      monthlyCredits: 40000,
    });
    expect(onePlanQuote(pro, 'monthly', undefined)).toMatchObject({
      totalMonthly: undefined,
      storageGB: undefined,
      monthlyCredits: undefined,
    });
  });
  test('free does not grant paid product tiers', () => {
    expect(Object.values(OXY_ONE_APP_SUBSCRIPTIONS).every((app) => app.tiers.Free === null)).toBe(
      true,
    );
    expect(Object.keys(OXY_ONE_APP_SUBSCRIPTIONS)).toHaveLength(7);
  });
});
