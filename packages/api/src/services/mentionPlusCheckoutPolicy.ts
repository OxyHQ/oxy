import { STANDALONE_PLUS_PRODUCTS, standalonePlusProductOfOffer } from '@oxy.so/contracts';

export function isMentionPlusOffer(offerId: string): boolean {
  return standalonePlusProductOfOffer(offerId) === STANDALONE_PLUS_PRODUCTS.mention;
}

/** Any product's standalone Plus offer (`@oxy.so/contracts` products/plus): Mention's or Allo's. */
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

export function mentionPlusSwitchUnavailable() {
  return new ApiError(
    409,
    'We could not verify the unused time on your Mention Plus subscription. Try again before purchasing Oxy One.',
    'MENTION_PLUS_SWITCH_UNAVAILABLE',
  );
}
