import { z } from 'zod';
import { isoDateTime, integerCheck, safeNumberCheck } from '@oxy.so/contracts';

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

export const mentionPlusCheckoutReviewSchema = z
  .object({
    immediateStart: z.literal(true),
    termsVersion: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/),
    amountMinorUnits: z.number().check(integerCheck()).check(safeNumberCheck()).positive(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    renewalDate: z.string().check(isoDateTime()),
  })
  .strict();
export type MentionPlusCheckoutReview = z.infer<typeof mentionPlusCheckoutReviewSchema>;

/** Match Peable's UTC calendar renewal, including end-of-month clamping. */
export function mentionPlusFirstRenewal(now: Date, interval: 'month' | 'year'): string {
  const month = now.getUTCMonth() + (interval === 'month' ? 1 : 12);
  const year = now.getUTCFullYear();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(lastDay, now.getUTCDate()))).toISOString();
}
