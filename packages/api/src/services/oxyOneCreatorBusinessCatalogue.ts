import { oneOfferDefinitions, type ProductOffer } from '@oxy.so/contracts';
import type { ProductBillingCatalogue } from './productBillingCatalogue.service';

/**
 * The Creator and Business offers for the billing catalogue, generated from the one
 * plan definition (`@oxy.so/contracts`, products/one.ts) and nothing else, in the
 * shape of the Mention Plus offers: one frozen bundle version per paid plan and
 * cadence, one tax-inclusive USD display price. Publishing them sells nothing: the
 * checkout refuses both audiences until their flags are set (`oxyOneAudienceGate`),
 * and each plan is listed with `purchasable: false`.
 *
 * Prices bound to a provider (`prices[]`) are written by the catalogue sync after the
 * offers exist, never here. Seats are a per-seat line on the Business subscription;
 * enabling Business needs that line's checkout and credit-pool mapping first.
 */
export function oxyOneCreatorBusinessCatalogue(): Pick<
  ProductBillingCatalogue,
  'offers' | 'personalPlans'
> {
  const offers: ProductOffer[] = [];
  const personalPlans: ProductBillingCatalogue['personalPlans'] = [];
  for (const audience of ['creator', 'business'] as const) {
    for (const offer of oneOfferDefinitions(audience)) {
      offers.push({
        schemaVersion: 1,
        id: offer.offerId,
        version: offer.offerVersion,
        kind: 'bundle',
        benefits: offer.benefits.map(({ displayName: _label, ...benefit }) => benefit),
      });
      personalPlans.push({
        offerId: offer.offerId,
        offerVersion: offer.offerVersion,
        displayName: offer.displayName,
        audience,
        kind: 'oxy_one',
        benefitNames: offer.benefits.map((benefit) => benefit.displayName),
        price: {
          currency: 'USD',
          amountMinorUnits: offer.priceMinorUnits,
          interval: offer.interval,
          trial: 'none',
          taxTreatment: 'inclusive',
          merchantTotal: 'final',
        },
      });
    }
  }
  return { offers, personalPlans };
}
