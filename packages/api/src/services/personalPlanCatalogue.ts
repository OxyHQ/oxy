import {
  getOnePlans,
  onePlanQuote,
  OXY_ONE_PERSONAL_BENEFITS,
  OXY_ONE_PERSONAL_TIERS,
  personalPlanCatalogueSchema,
  type OnePersonalTier,
  type PersonalPlanCatalogue,
  type ProductOffer,
} from '@oxy.so/contracts';
import { isOneOfferPurchasable } from './oxyOneAudienceGate';
import type { ProductBillingCatalogue } from './productBillingCatalogue.service';

/**
 * The version each Personal offer is published at. Saved offers are immutable and the
 * runtime maps one offer to one provider price, so a change of allowance is a new
 * version, never an edit. Go, Pro and Max are at v2 (credits 4,000 / 10,000 / 50,000,
 * the figures of `OXY_ONE_PERSONAL_PLANS`, section 25.2 of the Terms of Service); Free and
 * Ultra never changed.
 */
const PERSONAL_OFFER_VERSION: Record<OnePersonalTier, number> = {
  free: 1,
  go: 2,
  pro: 2,
  max: 2,
  ultra: 1,
};

/**
 * Monthly credits of the v1 Go, Pro and Max offers (they were 5,000 / 13,000 / 63,000
 * before v2). v1 is retired from sale but stays registered, and is emitted here, because
 * a subscription bought under it resolves on its v1 segment for the term it paid, and the
 * runtime fails startup registration if a registered offer is missing or differs. Nothing
 * lists or sells v1: it appears in `offers` only, never in `personalPlans`.
 */
const RETIRED_V1_MONTHLY_CREDITS: Partial<Record<OnePersonalTier, number>> = {
  go: 5000,
  pro: 13000,
  max: 63000,
};

type PersonalBenefitEntry = (typeof OXY_ONE_PERSONAL_BENEFITS)[OnePersonalTier][number];

/** The tier's benefits with its monthly credits set to `credits`; nothing else differs. */
function withMonthlyCredits(entries: readonly PersonalBenefitEntry[], credits: number) {
  return entries.map((entry) =>
    entry.kind === 'quota' && entry.productId === 'alia' && entry.key === 'monthly_credits'
      ? { ...entry, included: credits, displayName: `${credits} monthly credits` }
      : entry,
  );
}

const withoutLabel = (entries: readonly PersonalBenefitEntry[]) =>
  entries.map(({ displayName: _label, ...benefit }) => benefit);

/** Build the published Oxy One offer versions from the agreed terms. */
export function oxyOnePersonalCatalogue(): Pick<
  ProductBillingCatalogue,
  'offers' | 'personalPlans'
> {
  const offers: ProductOffer[] = [];
  const personalPlans: ProductBillingCatalogue['personalPlans'] = [];
  const plans = getOnePlans('personal');
  for (const [index, tier] of OXY_ONE_PERSONAL_TIERS.entries()) {
    const plan = plans[index];
    const displayName = `Oxy One ${plan.name}`;
    const entries = OXY_ONE_PERSONAL_BENEFITS[tier];
    const benefits = withoutLabel(entries);
    const benefitNames = entries.map((benefit) => benefit.displayName);
    const version = PERSONAL_OFFER_VERSION[tier];
    const retiredCredits = RETIRED_V1_MONTHLY_CREDITS[tier];
    const intervals = tier === 'free' ? [undefined] : (['month', 'year'] as const);
    for (const interval of intervals) {
      const id = `oxy_one_personal_${tier}${interval ? (interval === 'month' ? '_monthly' : '_annual') : ''}`;
      const amountMinorUnits =
        interval === 'year'
          ? onePlanQuote(plan, 'annual', undefined).totalAnnual
          : plan.monthlyPrice;
      offers.push({ schemaVersion: 1, id, version, kind: 'bundle', benefits });
      if (retiredCredits !== undefined)
        offers.push({
          schemaVersion: 1,
          id,
          version: 1,
          kind: 'bundle',
          benefits: withoutLabel(withMonthlyCredits(entries, retiredCredits)),
        });
      personalPlans.push({
        offerId: id,
        offerVersion: version,
        displayName,
        audience: 'personal',
        kind: 'oxy_one',
        benefitNames,
        ...(interval && amountMinorUnits !== undefined
          ? {
              price: {
                currency: 'USD',
                amountMinorUnits,
                interval,
                trial: 'none',
                taxTreatment: 'inclusive',
                merchantTotal: 'final',
              },
            }
          : {}),
      });
    }
  }
  return { offers, personalPlans };
}

/** Never infer public offers from provider prices, grants or existing plan names. */
export function readPersonalPlanCatalogue(
  catalogue: ProductBillingCatalogue,
  purchasesEnabled = false,
): PersonalPlanCatalogue {
  const plans = catalogue.personalPlans.map((plan) => {
    const offer = catalogue.offers.find(
      (value) => value.id === plan.offerId && value.version === plan.offerVersion,
    );
    if (!offer) throw new Error('Published offer version is unavailable');
    const { benefitNames, ...publicPlan } = plan;
    return {
      ...publicPlan,
      ...(isOneOfferPurchasable(plan.offerId) ? {} : { purchasable: false as const }),
      benefits: offer.benefits.map((benefit, index) => ({
        displayName: benefitNames[index],
        benefit,
      })),
    };
  });
  return personalPlanCatalogueSchema.parse({
    schemaVersion: 1,
    state: plans.length ? 'configured' : 'unconfigured',
    // A priced plan that may be bought: Free has no price, a closed audience says so itself.
    purchase:
      purchasesEnabled && plans.some((plan) => plan.price && plan.purchasable !== false)
        ? 'available'
        : 'unavailable',
    plans,
  });
}
