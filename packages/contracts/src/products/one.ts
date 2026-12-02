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

/** USD minor units. Monthly credits meet the advertised floor and add at least
 * 25% to the matching Alia standalone allowance (rounded up to 1,000 credits). */
export const OXY_ONE_PERSONAL_PLANS = {
  Free: { monthlyPrice: 0, monthlyCredits: 0, creditDiscount: 0, storageGB: 2 },
  Go: { monthlyPrice: 1500, monthlyCredits: 5000, creditDiscount: 5, storageGB: 20 },
  Pro: { monthlyPrice: 2999, monthlyCredits: 13000, creditDiscount: 10, storageGB: 100 },
  Max: { monthlyPrice: 9900, monthlyCredits: 63000, creditDiscount: 15, storageGB: 500 },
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

/** Annual rounding follows the billable base and per-seat line items. */
export function onePlanQuote(
  plan: OnePlan,
  period: 'monthly' | 'annual',
  seats: number | undefined,
) {
  const annual = (value: number) => Math.round(value * 12 * (1 - OXY_ONE_ANNUAL_DISCOUNT / 100));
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
