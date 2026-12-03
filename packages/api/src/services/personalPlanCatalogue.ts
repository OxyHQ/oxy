import {
  getOnePlans,
  onePlanQuote,
  OXY_ONE_PERSONAL_BENEFITS,
  OXY_ONE_PERSONAL_TIERS,
  personalPlanCatalogueSchema,
  type PersonalPlanCatalogue,
  type ProductOffer,
} from '@oxy.so/contracts';
import { isOneOfferPurchasable } from './oxyOneAudienceGate';
import type { ProductBillingCatalogue } from './productBillingCatalogue.service';

/** Build the first published Oxy One offer versions from the agreed terms. */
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
    const benefits = entries.map(({ displayName: _label, ...benefit }) => benefit);
    const benefitNames = entries.map((benefit) => benefit.displayName);
    const intervals = tier === 'free' ? [undefined] : (['month', 'year'] as const);
    for (const interval of intervals) {
      const id = `oxy_one_personal_${tier}${interval ? (interval === 'month' ? '_monthly' : '_annual') : ''}`;
      const amountMinorUnits =
        interval === 'year'
          ? onePlanQuote(plan, 'annual', undefined).totalAnnual
          : plan.monthlyPrice;
      offers.push({ schemaVersion: 1, id, version: 1, kind: 'bundle', benefits });
      personalPlans.push({
        offerId: id,
        offerVersion: 1,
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
