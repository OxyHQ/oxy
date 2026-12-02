import { mentionPlusFirstRenewal, mentionPlusTermsVersion } from '../mentionPlusCheckoutPolicy';
import { mentionPlusCheckoutReviewSchema } from '../../schemas/billing.schemas';
import {
  proratedWithdrawalRefund,
  withdrawalRefundMinorUnits,
} from '../mentionPlusWithdrawal.service';

it('requires explicit purchase and withdrawal opt-ins and a versioned terms binding', () => {
  const prior = process.env;
  try {
    process.env = { ...prior };
    delete process.env.BILLING_MENTION_PLUS_CHECKOUT_ENABLED;
    process.env.BILLING_MENTION_PLUS_WITHDRAWAL_ENABLED = 'true';
    process.env.BILLING_MENTION_PLUS_TERMS_VERSION = '2026-12-02';
    expect(mentionPlusTermsVersion()).toBeUndefined();
    process.env.BILLING_MENTION_PLUS_CHECKOUT_ENABLED = 'true';
    delete process.env.BILLING_MENTION_PLUS_WITHDRAWAL_ENABLED;
    expect(mentionPlusTermsVersion()).toBeUndefined();
    process.env.BILLING_MENTION_PLUS_WITHDRAWAL_ENABLED = 'true';
    expect(mentionPlusTermsVersion()).toBe('2026-12-02');
    delete process.env.BILLING_MENTION_PLUS_TERMS_VERSION;
    expect(mentionPlusTermsVersion()).toBeUndefined();
  } finally {
    process.env = prior;
  }
});

it('requires an active affirmative request and computes UTC renewal on calendar boundaries', () => {
  const review = {
    termsVersion: '2026-12-02',
    amountMinorUnits: 599,
    currency: 'USD',
    renewalDate: mentionPlusFirstRenewal(new Date('2027-01-31T23:59:59Z'), 'month'),
  };
  expect(review.renewalDate).toBe('2027-02-28T00:00:00.000Z');
  expect(mentionPlusFirstRenewal(new Date('2028-02-29T00:00:00Z'), 'year')).toBe(
    '2029-02-28T00:00:00.000Z',
  );
  expect(mentionPlusCheckoutReviewSchema.safeParse(review).success).toBe(false);
  expect(
    mentionPlusCheckoutReviewSchema.safeParse({ ...review, immediateStart: false }).success,
  ).toBe(false);
  expect(
    mentionPlusCheckoutReviewSchema.safeParse({ ...review, immediateStart: true }).success,
  ).toBe(true);
});

it('refunds the remaining tax-inclusive amount to the currency minor unit', () => {
  const start = new Date('2026-04-01T00:00:00Z');
  const end = new Date('2026-05-01T00:00:00Z');
  expect(proratedWithdrawalRefund(599, start, end, start)).toBe(599);
  expect(proratedWithdrawalRefund(599, start, end, new Date('2026-04-04T00:00:00Z'))).toBe(539);
  expect(proratedWithdrawalRefund(599, start, end, end)).toBe(0);
  expect(
    proratedWithdrawalRefund(
      5750,
      start,
      new Date('2027-04-01T00:00:00Z'),
      new Date('2026-04-04T00:00:00Z'),
    ),
  ).toBe(5703);
});

it('keeps a charge for used service only against stored immediate-start consent', () => {
  const start = new Date('2026-04-01T00:00:00Z');
  const end = new Date('2026-05-01T00:00:00Z');
  const requestedAt = new Date('2026-04-04T00:00:00Z');
  const consent = new Date('2026-04-01T00:00:00Z');
  expect(withdrawalRefundMinorUnits(599, consent, start, end, requestedAt)).toBe(539);
  expect(withdrawalRefundMinorUnits(599, null, start, end, requestedAt)).toBe(599);
  expect(withdrawalRefundMinorUnits(599, null, start, end, end)).toBe(599);
});
