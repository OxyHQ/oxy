import {
  type ProductBenefit,
  STANDALONE_PLUS_PRODUCTS,
  type StandalonePlusProduct,
  standalonePlusProductOfOffer,
} from '@oxy.so/contracts';

/** Any product's standalone Plus offer (`@oxy.so/contracts` products/plus): Mention's, Allo's, Homiio's. */
export function isStandalonePlusOffer(offerId: string): boolean {
  return standalonePlusProductOfOffer(offerId) !== undefined;
}

/**
 * An explicit switch independent of the shared Peable runtime: the reviewed terms version every
 * standalone Plus (Mention's, Allo's) is sold under, with the immediate start and the 14-day
 * withdrawal. It opens no product by itself: a product sells only once the catalogue publishes it.
 */
export function mentionPlusTermsVersion(): string | undefined {
  const version = process.env.BILLING_MENTION_PLUS_TERMS_VERSION;
  return process.env.BILLING_MENTION_PLUS_CHECKOUT_ENABLED === 'true' &&
    mentionPlusWithdrawalEnabled() &&
    version &&
    /^[a-zA-Z0-9._-]{1,80}$/.test(version)
    ? version
    : undefined;
}
export function mentionPlusWithdrawalEnabled(): boolean {
  return process.env.BILLING_MENTION_PLUS_WITHDRAWAL_ENABLED === 'true';
}

/** Match Peable's UTC calendar renewal, including end-of-month clamping. */
export function mentionPlusFirstRenewal(now: Date, interval: 'month' | 'year'): string {
  const month = now.getUTCMonth() + (interval === 'month' ? 1 : 12);
  const year = now.getUTCFullYear();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(lastDay, now.getUTCDate()))).toISOString();
}
import { ApiError } from '../utils/error';

/**
 * The standalone Plus products a bundle's benefits include (Oxy One includes Mention Plus and
 * Homiio+, never Allo Plus): the ones a person paying for them on their own is switched from.
 */
export function standalonePlusIncludedIn(
  benefits: readonly ProductBenefit[],
): StandalonePlusProduct[] {
  return Object.values(STANDALONE_PLUS_PRODUCTS).filter((product) =>
    benefits.some(
      (benefit) =>
        benefit.kind === 'capability' &&
        benefit.productId === product.productId &&
        benefit.key === product.capabilityKey,
    ),
  );
}

/**
 * Oxy One cannot switch the person from the standalone Plus they pay for. Mention keeps its own
 * code and wording, which its client localizes; every other Plus answers `PLUS_SWITCH_UNAVAILABLE`.
 */
export function plusSwitchUnavailable(products: readonly StandalonePlusProduct[]) {
  if (products.length === 1 && products[0] === STANDALONE_PLUS_PRODUCTS.mention)
    return new ApiError(
      409,
      'We could not verify the unused time on your Mention Plus subscription. Try again before purchasing Oxy One.',
      'MENTION_PLUS_SWITCH_UNAVAILABLE',
    );
  if (products.length === 1)
    return new ApiError(
      409,
      `We could not verify the unused time on your ${products[0].displayName} subscription. Try again before purchasing Oxy One.`,
      'PLUS_SWITCH_UNAVAILABLE',
    );
  // One Oxy One checkout replaces one standalone Plus.
  return new ApiError(
    409,
    `Oxy One includes ${products.map((product) => product.displayName).join(' and ')}, which you pay for separately. Oxy One can replace only one of them at a time.`,
    'PLUS_SWITCH_UNAVAILABLE',
  );
}

/** A standalone Plus the person's Oxy One already includes. Mention keeps its own code. */
export function plusIncludedInOxyOne(product: StandalonePlusProduct) {
  return product === STANDALONE_PLUS_PRODUCTS.mention
    ? new ApiError(
        409,
        'Mention Plus is already included in Oxy One',
        'MENTION_PLUS_INCLUDED_IN_OXY_ONE',
      )
    : new ApiError(
        409,
        `${product.displayName} is already included in Oxy One`,
        'PLUS_INCLUDED_IN_OXY_ONE',
      );
}
