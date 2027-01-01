import {
  businessBoostGrantMinorUnits,
  getOnePlanDefinitions,
  OXY_ONE_BUSINESS_BOOST_BASE_MINOR_UNITS,
  OXY_ONE_BUSINESS_BOOST_EQUIVALENTS,
  oneOfferDefinitions,
  type OneAudience,
  type PersonalPlanMode,
} from '../one';
import { productBenefitSchema } from '../access';

/**
 * Section 25 of the published Terms of Service (oxy.so/transparency/legal/terms, #section-26
 * still resolves to it) is the legal source for plan terms. The tables below are copied from it verbatim, in the
 * units it prints (US$ amounts as minor units, GB, credits a month, discount %). A
 * change to `one.ts` that departs from the Terms fails here; the fix is to republish
 * the Terms first, never to edit these numbers to follow the code.
 */
type Row = [
  name: string,
  monthly: number,
  annual: number | null,
  storageGB: number,
  credits: number,
  discount: number,
  apps: string[],
];
const personal: Row[] = [
  ['Free', 0, null, 2, 0, 0, []],
  ['Go', 1500, 14400, 20, 4000, 5, ['Gemies Go', 'Mention Plus', 'Noted +', 'Homiio Plus']],
  [
    'Pro',
    2999,
    28790,
    100,
    10000,
    10,
    ['Gemies Pro', 'Mention Plus', 'Noted +', 'Homiio Plus', 'Inbox Plus', 'Clarity Plus'],
  ],
  [
    'Max',
    9900,
    95040,
    500,
    50000,
    15,
    ['Gemies Max', 'Mention Plus', 'Noted +', 'Homiio Plus', 'Inbox Plus', 'Clarity Plus'],
  ],
  [
    'Ultra',
    40000,
    384000,
    2000,
    200000,
    20,
    ['Gemies Ultra', 'Mention Plus', 'Noted +', 'Homiio Plus', 'Inbox Plus', 'Clarity Plus'],
  ],
];
const family: Row[] = [
  ['Go', 2500, 24000, 40, 8000, 5, personal[1][6]],
  ['Pro', 4900, 47040, 200, 20000, 10, personal[2][6]],
  ['Max', 16900, 162240, 1000, 100000, 15, personal[3][6]],
  ['Ultra', 59900, 575040, 4000, 300000, 20, personal[4][6]],
];
const creator: Row[] = [
  ['Go', 2900, 27840, 20, 10000, 10, ['Gemies Go', 'Mention Plus', 'Noted +', 'Mercaria Creator']],
  [
    'Pro',
    6900,
    66240,
    100,
    25000,
    15,
    ['Gemies Pro', 'Mention Plus', 'Noted +', 'Mercaria Creator', 'Inbox Plus', 'Clarity Plus'],
  ],
  [
    'Max',
    14900,
    143040,
    500,
    60000,
    20,
    ['Gemies Max', 'Mention Plus', 'Noted +', 'Mercaria Creator', 'Inbox Plus', 'Clarity Plus'],
  ],
  [
    'Ultra',
    49900,
    479040,
    2000,
    250000,
    25,
    ['Gemies Ultra', 'Mention Plus', 'Noted +', 'Mercaria Creator', 'Inbox Plus', 'Clarity Plus'],
  ],
];

function summarize(audience: OneAudience, mode: PersonalPlanMode = 'individual') {
  return getOnePlanDefinitions(audience, mode).map((plan) => [
    plan.name,
    plan.monthlyPrice,
    plan.annualPrice,
    plan.storageGB,
    plan.monthlyCredits,
    plan.creditDiscount,
    plan.apps.map((app) => `${app.name} ${app.tier}`),
  ]);
}

describe('Terms of Service, section 25.2: plans and prices', () => {
  test('Personal (individual)', () => expect(summarize('personal')).toEqual(personal));
  test('Personal (Family)', () => expect(summarize('personal', 'family')).toEqual(family));
  test('Creator', () => expect(summarize('creator')).toEqual(creator));

  test('Business base and per-seat terms', () => {
    // name, base/mo, seat/mo, base/yr, seat/yr, storage base+seat GB, credits base+seat, discount
    const published = [
      ['Go', 3900, 900, 37440, 8640, 20, 5, 8000, 2000, 15],
      ['Pro', 9999, 1900, 95990, 18240, 100, 10, 25000, 5000, 25],
      ['Max', 19900, 2900, 191040, 27840, 500, 25, 60000, 8000, 30],
      ['Ultra', 59900, 4900, 575040, 47040, 2000, 50, 200000, 15000, 35],
    ];
    expect(
      getOnePlanDefinitions('business').map((plan) => [
        plan.name,
        plan.monthlyPrice,
        plan.monthlySeatPrice,
        plan.annualPrice,
        plan.annualSeatPrice,
        plan.storageGB,
        plan.storagePerSeatGB,
        plan.monthlyCredits,
        plan.creditsPerSeat,
        plan.creditDiscount,
      ]),
    ).toEqual(published);
  });

  test('Business app subscriptions and the Mercaria or Homiio choice', () => {
    const plans = getOnePlanDefinitions('business');
    const names = (apps: readonly { name: string; tier: string }[]) =>
      apps.map((app) => `${app.name} ${app.tier}`);
    expect(names(plans[0].apps)).toEqual(['Gemies Go', 'Mention Plus', 'Noted +']);
    for (const plan of plans.slice(1))
      expect(names(plan.apps)).toEqual([
        `Gemies ${plan.name}`,
        'Mention Plus',
        'Noted +',
        'Inbox Plus',
        'Clarity Plus',
      ]);
    expect(plans.map((plan) => names(plan.appChoice ?? []))).toEqual([
      ['Mercaria Go', 'Homiio Plus'],
      ['Mercaria Plus', 'Homiio Plus'],
      ['Mercaria Plus', 'Homiio Plus'],
      ['Mercaria Ultra', 'Homiio Plus'],
    ]);
  });

  test('only Business plans carry the Boost allowance (section 25.6.3)', () => {
    for (const [audience, mode] of [
      ['personal', 'individual'],
      ['personal', 'family'],
      ['creator', 'individual'],
    ] as const)
      for (const plan of getOnePlanDefinitions(audience, mode))
        expect(plan.businessBoostGrant).toBe(false);
    expect(getOnePlanDefinitions('business').every((plan) => plan.businessBoostGrant)).toBe(true);
  });
});

describe('Terms of Service, section 25.6.3: Business Boost allowance', () => {
  test('is US$50 a month, as one configured base value', () => {
    expect(OXY_ONE_BUSINESS_BOOST_BASE_MINOR_UNITS).toBe(5000);
    expect(businessBoostGrantMinorUnits('USD')).toBe(5000);
    expect(businessBoostGrantMinorUnits('usd')).toBe(5000);
  });
  test('every other currency is a fixed table entry; an unknown one has none', () => {
    for (const [currency, amount] of Object.entries(OXY_ONE_BUSINESS_BOOST_EQUIVALENTS))
      expect(Number.isSafeInteger(amount) && amount > 0 && /^[A-Z]{3}$/.test(currency)).toBe(true);
    expect(businessBoostGrantMinorUnits('JPY')).toBeUndefined();
  });
});

describe('Creator and Business offers', () => {
  const offers = [...oneOfferDefinitions('creator'), ...oneOfferDefinitions('business')];
  test('one monthly and one annual offer per paid plan, priced from the definition', () => {
    expect(offers).toHaveLength((creator.length + 4) * 2);
    for (const row of creator) {
      const key = row[0].toLowerCase();
      expect(
        offers.find((o) => o.offerId === `oxy_one_creator_${key}_monthly`)?.priceMinorUnits,
      ).toBe(row[1]);
      expect(
        offers.find((o) => o.offerId === `oxy_one_creator_${key}_annual`)?.priceMinorUnits,
      ).toBe(row[2]);
    }
    expect(offers.find((o) => o.offerId === 'oxy_one_business_pro_annual')?.priceMinorUnits).toBe(
      95990,
    );
  });
  test('every benefit is a valid ledger benefit; only Business grants the Boost allowance', () => {
    for (const offer of offers) {
      for (const { displayName: _name, ...benefit } of offer.benefits)
        expect(() => productBenefitSchema.parse(benefit)).not.toThrow();
      // Mention retired its Plus themes (Mention#2512): no offer grants `mention:mono_theme`.
      expect(offer.benefits.filter((b) => b.productId === 'mention').map((b) => b.key)).toEqual(
        offer.audience === 'business' ? ['plus', 'business_boost_grant'] : ['plus'],
      );
    }
  });
});
