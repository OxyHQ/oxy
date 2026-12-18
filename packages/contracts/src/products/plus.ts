import type { ProductOffer } from './access';

/**
 * A product's Plus sold on its own: the product, the capability that grants it in the access
 * ledger, and the monthly and annual individual offers that carry it. One shape for every app
 * (Mention Plus, Allo Plus, Homiio+), so billing, withdrawals and the apps' Plus screens read
 * the same identities instead of each keeping a copy.
 *
 * These are public ids, never a price: an offer is sold only once the reviewed product catalogue
 * (`BILLING_PRODUCT_CATALOGUE_FILE`) declares it, binds it to a provider price and publishes it in
 * `productPlans`. Until then the product's plans answer `purchase: unavailable` with no plan.
 */
export interface StandalonePlusOffer {
  readonly offerId: string;
  readonly offerVersion: number;
}

export interface StandalonePlusProduct {
  readonly productId: string;
  /** The ledger capability that is the product's Plus. */
  readonly capabilityKey: string;
  /** The name a person reads ("Mention Plus"). */
  readonly displayName: string;
  readonly offers: { readonly month: StandalonePlusOffer; readonly year: StandalonePlusOffer };
}

export const STANDALONE_PLUS_PRODUCTS = {
  mention: {
    productId: 'mention',
    capabilityKey: 'plus',
    displayName: 'Mention Plus',
    offers: {
      month: { offerId: 'mention_plus_monthly', offerVersion: 1 },
      year: { offerId: 'mention_plus_annual', offerVersion: 1 },
    },
  },
  // Allo's Plus: declared here, sold only once the owner sets its price in the catalogue.
  allo: {
    productId: 'allo',
    capabilityKey: 'plus',
    displayName: 'Allo Plus',
    offers: {
      month: { offerId: 'allo_plus_monthly', offerVersion: 1 },
      year: { offerId: 'allo_plus_annual', offerVersion: 1 },
    },
  },
  // Homiio's Plus: declared here, sold only once the owner sets its price in the catalogue. Oxy One
  // Personal also grants this same capability (products/one): two sources, one Homiio+.
  homiio: {
    productId: 'homiio',
    capabilityKey: 'plus',
    displayName: 'Homiio+',
    offers: {
      month: { offerId: 'homiio_plus_monthly', offerVersion: 1 },
      year: { offerId: 'homiio_plus_annual', offerVersion: 1 },
    },
  },
} as const satisfies Record<string, StandalonePlusProduct>;

export type StandalonePlusProductId = keyof typeof STANDALONE_PLUS_PRODUCTS;

/** The standalone Plus of `productId`, or `undefined` for a product that sells none. */
export function standalonePlusProduct(productId: string): StandalonePlusProduct | undefined {
  return Object.prototype.hasOwnProperty.call(STANDALONE_PLUS_PRODUCTS, productId)
    ? STANDALONE_PLUS_PRODUCTS[productId as StandalonePlusProductId]
    : undefined;
}

/** Every standalone Plus offer id (any product, either period). */
export function standalonePlusOfferIds(): string[] {
  return Object.values(STANDALONE_PLUS_PRODUCTS).flatMap((product) => [
    product.offers.month.offerId,
    product.offers.year.offerId,
  ]);
}

/** The standalone Plus whose monthly or annual offer is `offerId`, or `undefined`. */
export function standalonePlusProductOfOffer(offerId: string): StandalonePlusProduct | undefined {
  return Object.values(STANDALONE_PLUS_PRODUCTS).find(
    (product) =>
      product.offers.month.offerId === offerId || product.offers.year.offerId === offerId,
  );
}

/**
 * Whether a frozen offer is exactly a product's standalone Plus: an individual offer of one of its
 * two ids whose benefits are that product's only and include its Plus capability.
 */
export function isStandalonePlusOffer(offer: ProductOffer): boolean {
  const product = standalonePlusProductOfOffer(offer.id);
  return (
    product !== undefined &&
    offer.kind === 'individual' &&
    offer.benefits.every((benefit) => benefit.productId === product.productId) &&
    offer.benefits.some(
      (benefit) => benefit.kind === 'capability' && benefit.key === product.capabilityKey,
    )
  );
}
