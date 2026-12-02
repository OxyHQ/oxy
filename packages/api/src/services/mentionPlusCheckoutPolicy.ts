export function isMentionPlusOffer(offerId: string): boolean {
  return offerId === 'mention_plus_monthly' || offerId === 'mention_plus_annual';
}

/** An explicit product-level switch independent of the shared Peable runtime. */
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
