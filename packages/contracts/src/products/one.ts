import type { ProductBenefit } from './access';

/** Oxy One commercial catalogue. Source: website /one and approved commercial terms.
 * Display terms do not grant access: fulfillment requires verified provider evidence. */
export type PersonalPlanMode = 'individual' | 'family';
export type OneAudience = 'personal' | 'creator' | 'business';
export interface OnePlan {
  name: string;
  monthlyPrice: number;
  monthlyCredits: number;
  creditDiscount: number;
  /** Shared storage in decimal GB. */
  storageGB: number;
  storagePerSeatGB?: number;
  monthlySeatPrice?: number;
  creditsPerSeat?: number;
}

export const OXY_ONE_ANNUAL_DISCOUNT = 20;
export const OXY_ONE_FAMILY_MEMBERS = 6;
export const OXY_ONE_AUDIENCE_THEMES = {
  personal: 'one-plans-theme',
  creator: 'one-creator-theme',
  business: 'one-professional-theme',
} as const;

/** USD minor units. Monthly credits are Annex D2.2's, the legal source:
 * `__tests__/oneAnnexD.test.ts` pins them. A higher allowance is a Terms change first. */
export const OXY_ONE_PERSONAL_PLANS = {
  Free: { monthlyPrice: 0, monthlyCredits: 0, creditDiscount: 0, storageGB: 2 },
  Go: { monthlyPrice: 1500, monthlyCredits: 4000, creditDiscount: 5, storageGB: 20 },
  Pro: { monthlyPrice: 2999, monthlyCredits: 10000, creditDiscount: 10, storageGB: 100 },
  Max: { monthlyPrice: 9900, monthlyCredits: 50000, creditDiscount: 15, storageGB: 500 },
  Ultra: { monthlyPrice: 40000, monthlyCredits: 200000, creditDiscount: 20, storageGB: 2000 },
} as const;

export const OXY_ONE_PERSONAL_TIERS = ['free', 'go', 'pro', 'max', 'ultra'] as const;
export type OnePersonalTier = (typeof OXY_ONE_PERSONAL_TIERS)[number];

/** A family quota belongs to the whole group, never multiplied by member count. */
export const OXY_ONE_FAMILY_PLANS = {
  Go: { monthlyPrice: 2500, monthlyCredits: 8000, creditDiscount: 5, storageGB: 40 },
  Pro: { monthlyPrice: 4900, monthlyCredits: 20000, creditDiscount: 10, storageGB: 200 },
  Max: { monthlyPrice: 16900, monthlyCredits: 100000, creditDiscount: 15, storageGB: 1000 },
  Ultra: { monthlyPrice: 59900, monthlyCredits: 300000, creditDiscount: 20, storageGB: 4000 },
} as const;

export const OXY_ONE_BUSINESS_PLANS = {
  Go: {
    monthlyPrice: 3900,
    monthlySeatPrice: 900,
    monthlyCredits: 8000,
    creditsPerSeat: 2000,
    creditDiscount: 15,
    storageGB: 20,
    storagePerSeatGB: 5,
  },
  Pro: {
    monthlyPrice: 9999,
    monthlySeatPrice: 1900,
    monthlyCredits: 25000,
    creditsPerSeat: 5000,
    creditDiscount: 25,
    storageGB: 100,
    storagePerSeatGB: 10,
  },
  Max: {
    monthlyPrice: 19900,
    monthlySeatPrice: 2900,
    monthlyCredits: 60000,
    creditsPerSeat: 8000,
    creditDiscount: 30,
    storageGB: 500,
    storagePerSeatGB: 25,
  },
  Ultra: {
    monthlyPrice: 59900,
    monthlySeatPrice: 4900,
    monthlyCredits: 200000,
    creditsPerSeat: 15000,
    creditDiscount: 35,
    storageGB: 2000,
    storagePerSeatGB: 50,
  },
} as const;

/** Verification, basic app access and model access are not subscription gates. */
export const OXY_ONE_CREATOR_PLANS = {
  Go: { monthlyPrice: 2900, monthlyCredits: 10000, creditDiscount: 10, storageGB: 20 },
  Pro: { monthlyPrice: 6900, monthlyCredits: 25000, creditDiscount: 15, storageGB: 100 },
  Max: { monthlyPrice: 14900, monthlyCredits: 60000, creditDiscount: 20, storageGB: 500 },
  Ultra: { monthlyPrice: 49900, monthlyCredits: 250000, creditDiscount: 25, storageGB: 2000 },
} as const;

export function getOnePlans(
  audience: OneAudience,
  mode: PersonalPlanMode = 'individual',
): OnePlan[] {
  const plans =
    audience === 'business'
      ? OXY_ONE_BUSINESS_PLANS
      : audience === 'creator'
        ? OXY_ONE_CREATOR_PLANS
        : mode === 'family'
          ? OXY_ONE_FAMILY_PLANS
          : OXY_ONE_PERSONAL_PLANS;
  return Object.entries(plans).map(([name, plan]) => ({ name, ...plan }));
}

/** Each product owns its tier names; an Oxy One level selects an app subscription.
 * Bundle inclusion is a proposal and does not activate product entitlements. */
export const OXY_ONE_APP_SUBSCRIPTIONS = {
  alia: { name: 'Alia', tiers: { Free: null, Go: 'Go', Pro: 'Pro', Max: 'Max', Ultra: 'Ultra' } },
  // Product-owned names; these bundle mappings remain a proposal.
  mention: {
    name: 'Mention',
    tiers: { Free: null, Go: 'Plus', Pro: 'Plus', Max: 'Plus', Ultra: 'Plus' },
  },
  mercaria: {
    name: 'Mercaria',
    tiers: { Free: null, Go: 'Go', Pro: 'Plus', Max: 'Plus', Ultra: 'Ultra' },
    creatorTiers: { Free: null, Go: 'Creator', Pro: 'Creator', Max: 'Creator', Ultra: 'Creator' },
  },
  noted: { name: 'Noted', tiers: { Free: null, Go: '+', Pro: '+', Max: '+', Ultra: '+' } },
  clarity: {
    name: 'Clarity',
    tiers: { Free: null, Go: null, Pro: 'Plus', Max: 'Plus', Ultra: 'Plus' },
  },
  inbox: {
    name: 'Inbox',
    tiers: { Free: null, Go: null, Pro: 'Plus', Max: 'Plus', Ultra: 'Plus' },
  },
  homiio: {
    name: 'Homiio',
    tiers: { Free: null, Go: 'Plus', Pro: 'Plus', Max: 'Plus', Ultra: 'Plus' },
  },
} as const;

type PersonalBenefit = ProductBenefit & { displayName: string };

function personalBenefits(
  tier: OnePersonalTier,
  tierName: keyof typeof OXY_ONE_PERSONAL_PLANS,
): readonly PersonalBenefit[] {
  const plan = OXY_ONE_PERSONAL_PLANS[tierName];
  const capability = (productId: string, key: string, displayName: string): PersonalBenefit => ({
    kind: 'capability',
    productId,
    key,
    displayName,
  });
  const quota = (
    productId: string,
    key: string,
    unit: string,
    included: number,
    displayName: string,
  ): PersonalBenefit => ({
    kind: 'quota',
    productId,
    key,
    unit,
    included,
    combination: 'maximum',
    displayName,
  });
  const storage = plan.storageGB >= 1000 ? `${plan.storageGB / 1000} TB` : `${plan.storageGB} GB`;
  const benefits = [
    capability('oxy_one', tier, `Oxy One ${tierName}`),
    quota(
      'oxy_one',
      'storage_bytes',
      'byte',
      plan.storageGB * 1_000_000_000,
      `${storage} shared storage`,
    ),
  ];
  if (tier !== 'free') {
    benefits.push(
      capability('mention', 'plus', 'Mention Plus'),
      capability('mention', 'mono_theme', 'Mention mono personalization'),
      capability('alia', tier, `Alia ${tierName}`),
      ...(['inbox', 'clarity', 'homiio'] as const).flatMap((appId) => {
        const app = OXY_ONE_APP_SUBSCRIPTIONS[appId];
        return app.tiers[tierName] === 'Plus'
          ? [capability(appId, 'plus', `${app.name} Plus`)]
          : [];
      }),
      capability('noted', 'plus_storage', 'Noted+ shared storage'),
      quota(
        'alia',
        'monthly_credits',
        'alia_credit',
        plan.monthlyCredits,
        `${plan.monthlyCredits} monthly credits`,
      ),
      quota(
        'oxy_one',
        'credit_pack_discount',
        'percent',
        plan.creditDiscount,
        `${plan.creditDiscount}% credit-pack discount`,
      ),
    );
  }
  return benefits;
}

/** Personal ledger benefits for both cadences. Allowances reset monthly. Noted+
 * draws from the same storage quota, and only paid provider evidence grants benefits. */
export const OXY_ONE_PERSONAL_BENEFITS = {
  free: personalBenefits('free', 'Free'),
  go: personalBenefits('go', 'Go'),
  pro: personalBenefits('pro', 'Pro'),
  max: personalBenefits('max', 'Max'),
  ultra: personalBenefits('ultra', 'Ultra'),
} as const;

/** Annual price of one billable line: twelve months less the annual discount,
 * rounded to the nearest minor unit (Annex D2.1). */
export function oneAnnualMinorUnits(monthlyMinorUnits: number): number {
  return Math.round(monthlyMinorUnits * 12 * (1 - OXY_ONE_ANNUAL_DISCOUNT / 100));
}

/** Annual rounding follows the billable base and per-seat line items. */
export function onePlanQuote(
  plan: OnePlan,
  period: 'monthly' | 'annual',
  seats: number | undefined,
) {
  const annual = oneAnnualMinorUnits;
  const baseAnnual = annual(plan.monthlyPrice);
  const seatAnnual =
    plan.monthlySeatPrice === undefined ? undefined : annual(plan.monthlySeatPrice);
  const known = plan.monthlySeatPrice === undefined || seats !== undefined;
  const totalAnnual = known ? baseAnnual + (seatAnnual ?? 0) * (seats ?? 0) : undefined;
  return {
    baseMonthly: period === 'annual' ? Math.round(baseAnnual / 12) : plan.monthlyPrice,
    seatMonthly:
      seatAnnual === undefined
        ? undefined
        : period === 'annual'
          ? Math.round(seatAnnual / 12)
          : plan.monthlySeatPrice,
    totalMonthly:
      totalAnnual === undefined
        ? undefined
        : period === 'annual'
          ? Math.round(totalAnnual / 12)
          : plan.monthlyPrice + (plan.monthlySeatPrice ?? 0) * (seats ?? 0),
    totalAnnual,
    storageGB: known ? plan.storageGB + (plan.storagePerSeatGB ?? 0) * (seats ?? 0) : undefined,
    monthlyCredits: known
      ? plan.monthlyCredits + (plan.creditsPerSeat ?? 0) * (seats ?? 0)
      : undefined,
  };
}

/* -------------------------------------------------------------------------- *
 * ONE plan definition: every consumer (billing catalogue, accounts, website)
 * reads plan terms from here. The tables above are its data; the functions
 * below are its views. Annex D of the published Terms is the legal source, and
 * `__tests__/oneAnnexD.test.ts` pins this file to it number by number.
 * -------------------------------------------------------------------------- */

/** An app subscription a plan includes, named as the app's own tier. */
export interface OneIncludedApp {
  appId: string;
  name: string;
  tier: string;
}

/** One plan with everything Annex D states about it, USD minor units. */
export interface OnePlanDefinition extends OnePlan {
  audience: OneAudience;
  mode: PersonalPlanMode;
  /** Annual total for the base line; `null` for Free, which is not a paid contract. */
  annualPrice: number | null;
  /** Annual per-seat line (Business only). */
  annualSeatPrice?: number;
  /** Subscriptions every buyer of the plan gets. */
  apps: readonly OneIncludedApp[];
  /** Business only: the organisation picks exactly one of these (D2.5). */
  appChoice?: readonly OneIncludedApp[];
  /** Business plans include the monthly Mention Boost allowance (D6.3). */
  businessBoostGrant: boolean;
}

type OneTierName = 'Free' | 'Go' | 'Pro' | 'Max' | 'Ultra';

function includedApps(audience: OneAudience, tier: OneTierName): OneIncludedApp[] {
  if (tier === 'Free') return [];
  const app = (appId: string, tierName: string | null | undefined): OneIncludedApp[] => {
    const entry = OXY_ONE_APP_SUBSCRIPTIONS[appId as keyof typeof OXY_ONE_APP_SUBSCRIPTIONS];
    return tierName ? [{ appId, name: entry.name, tier: tierName }] : [];
  };
  const subscriptions = (appId: keyof typeof OXY_ONE_APP_SUBSCRIPTIONS) =>
    OXY_ONE_APP_SUBSCRIPTIONS[appId].tiers[tier];
  const inboxAndClarity = [
    ...app('inbox', subscriptions('inbox')),
    ...app('clarity', subscriptions('clarity')),
  ];
  const common = [
    ...app('alia', subscriptions('alia')),
    ...app('mention', subscriptions('mention')),
    ...app('noted', subscriptions('noted')),
  ];
  // Annex D2.2 / D2.3 list Homiio Plus and no Mercaria for Personal.
  if (audience === 'personal')
    return [...common, ...app('homiio', subscriptions('homiio')), ...inboxAndClarity];
  // D2.4: Creator carries Mercaria Creator and never Homiio Plus.
  if (audience === 'creator')
    return [
      ...common,
      ...app('mercaria', OXY_ONE_APP_SUBSCRIPTIONS.mercaria.creatorTiers[tier]),
      ...inboxAndClarity,
    ];
  // D2.5: the Mercaria / Homiio choice is the organisation's, see `appChoice`.
  return [...common, ...inboxAndClarity];
}

function appChoice(audience: OneAudience, tier: OneTierName): OneIncludedApp[] | undefined {
  if (audience !== 'business' || tier === 'Free') return undefined;
  const mercaria = OXY_ONE_APP_SUBSCRIPTIONS.mercaria;
  return [
    { appId: 'mercaria', name: mercaria.name, tier: mercaria.tiers[tier] as string },
    { appId: 'homiio', name: 'Homiio', tier: 'Plus' },
  ];
}

/** Every plan of an audience (Family for `mode: 'family'`) in published order. */
export function getOnePlanDefinitions(
  audience: OneAudience,
  mode: PersonalPlanMode = 'individual',
): OnePlanDefinition[] {
  const family = audience === 'personal' && mode === 'family';
  return getOnePlans(audience, mode).map((plan) => {
    const tier = plan.name as OneTierName;
    const choice = appChoice(audience, tier);
    return {
      ...plan,
      audience,
      mode: family ? 'family' : 'individual',
      annualPrice: plan.monthlyPrice === 0 ? null : oneAnnualMinorUnits(plan.monthlyPrice),
      ...(plan.monthlySeatPrice === undefined
        ? {}
        : { annualSeatPrice: oneAnnualMinorUnits(plan.monthlySeatPrice) }),
      apps: includedApps(audience, tier),
      ...(choice ? { appChoice: choice } : {}),
      businessBoostGrant: audience === 'business',
    };
  });
}

/**
 * The Business Mention Boost allowance (Annex D6.3). ONE configured amount: US$50 a
 * month for each paid Business plan, in USD minor units. The table lists the fixed
 * equivalent in every other settlement currency; it is never converted live, neither
 * when the allowance is granted nor when it is spent. A currency absent from the
 * table has no allowance until an equivalent is approved and published with the Terms.
 */
export const OXY_ONE_BUSINESS_BOOST_BASE_MINOR_UNITS = 5000;
export const OXY_ONE_BUSINESS_BOOST_EQUIVALENTS: Readonly<Record<string, number>> = {
  USD: OXY_ONE_BUSINESS_BOOST_BASE_MINOR_UNITS,
  /** PROVISIONAL: not in the Terms; needs the owner's sign-off before any EUR Business price is catalogued. */
  EUR: 4600,
};

/** The fixed allowance in a settlement currency, or `undefined` when none is approved. */
export function businessBoostGrantMinorUnits(currency: string): number | undefined {
  return OXY_ONE_BUSINESS_BOOST_EQUIVALENTS[currency.toUpperCase()];
}

/** A published Creator or Business offer, in the shape of the Mention Plus offers. */
export interface OneOfferDefinition {
  offerId: string;
  offerVersion: 1;
  audience: 'creator' | 'business';
  tier: OneTierName;
  interval: 'month' | 'year';
  displayName: string;
  /** USD minor units, tax inclusive; the base line only (seats are priced per seat). */
  priceMinorUnits: number;
  benefits: readonly (ProductBenefit & { displayName: string })[];
}

/**
 * Offer ids follow Mention Plus (`mention_plus_monthly`, `mention_plus_annual`):
 * `oxy_one_<audience>_<tier>_monthly|annual`. Business seats are a per-seat line on
 * the same subscription, so an offer carries the base benefits only; the Mercaria or
 * Homiio choice is made on the organisation, not frozen into the offer.
 */
export function oneOfferDefinitions(audience: 'creator' | 'business'): OneOfferDefinition[] {
  const capability = (productId: string, key: string, displayName: string) =>
    ({ kind: 'capability', productId, key, displayName }) as const;
  const quota = (
    productId: string,
    key: string,
    unit: string,
    included: number,
    combination: 'maximum' | 'sum',
    displayName: string,
  ) => ({ kind: 'quota', productId, key, unit, included, combination, displayName }) as const;
  return getOnePlanDefinitions(audience).flatMap((plan) => {
    const tier = plan.name as OneTierName;
    const key = tier.toLowerCase();
    const storage = plan.storageGB >= 1000 ? `${plan.storageGB / 1000} TB` : `${plan.storageGB} GB`;
    const combination = audience === 'business' ? 'sum' : 'maximum';
    const benefits: (ProductBenefit & { displayName: string })[] = [
      capability(
        'oxy_one',
        `${audience}_${key}`,
        `Oxy One ${audience === 'creator' ? 'Creator' : 'Business'} ${tier}`,
      ),
      quota(
        'oxy_one',
        'storage_bytes',
        'byte',
        plan.storageGB * 1_000_000_000,
        combination,
        `${storage} shared storage`,
      ),
      capability('mention', 'plus', 'Mention Plus'),
      capability('mention', 'mono_theme', 'Mention mono personalization'),
      capability('alia', key, `Alia ${tier}`),
      capability('noted', 'plus_storage', 'Noted+ shared storage'),
      ...plan.apps
        .filter(
          (app) => app.appId === 'inbox' || app.appId === 'clarity' || app.appId === 'mercaria',
        )
        .map((app) =>
          app.appId === 'mercaria'
            ? capability('mercaria', 'creator', 'Mercaria Creator')
            : capability(app.appId, 'plus', `${app.name} Plus`),
        ),
      quota(
        'alia',
        'monthly_credits',
        'alia_credit',
        plan.monthlyCredits,
        combination,
        `${plan.monthlyCredits} monthly credits`,
      ),
      quota(
        'oxy_one',
        'credit_pack_discount',
        'percent',
        plan.creditDiscount,
        'maximum',
        `${plan.creditDiscount}% credit-pack discount`,
      ),
    ];
    if (plan.businessBoostGrant)
      benefits.push(
        capability('mention', 'business_boost_grant', 'Monthly Mention Boost allowance'),
      );
    return (['month', 'year'] as const).map((interval) => ({
      offerId: `oxy_one_${audience}_${key}_${interval === 'month' ? 'monthly' : 'annual'}`,
      offerVersion: 1 as const,
      audience,
      tier,
      interval,
      displayName: `Oxy One ${audience === 'creator' ? 'Creator' : 'Business'} ${tier}`,
      priceMinorUnits: interval === 'month' ? plan.monthlyPrice : (plan.annualPrice as number),
      benefits,
    }));
  });
}

/** Capability the access ledger grants for the Business Boost allowance. */
export const MENTION_BUSINESS_BOOST_GRANT_CAPABILITY = {
  productId: 'mention',
  key: 'business_boost_grant',
} as const;
