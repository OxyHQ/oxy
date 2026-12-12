import { z } from 'zod';
import { integerCheck, safeNumberCheck } from './numberChecks';
import { isoDateTime } from './stringChecks';

/**
 * The Business Boost credit, as Oxy's Mention workload API serves it
 * (`/billing/mention-boost-credits`, receiver `oxy:mention-boost`).
 *
 * Oxy grants each paid Business plan a monthly Mention Boost allowance (Terms of Service, section 25.6.3).
 * Mention reads the balance, takes it before any card charge under the checkout key,
 * and tells Oxy the verified outcome of the payable remainder. The allowance is
 * Boost-only, expires with its month, has no cash value, and is never restored on a
 * withdrawal. Amounts are integer minor units of the requested currency.
 *
 * Platform-agnostic: zod only, no `require()`.
 */
export const MENTION_BOOST_CREDIT_CURRENCY = /^[A-Z]{3}$/;
const currency = z.string().regex(MENTION_BOOST_CREDIT_CURRENCY);
const minorUnits = z.number().check(integerCheck()).check(safeNumberCheck()).nonnegative();
/** Mention's contribution id: 8-160 of letters, digits, underscore, hyphen. */
export const mentionBoostCreditKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,160}$/);
const billingPeriodId = z.string().min(1).max(160);

export const mentionBoostCreditReadQuerySchema = z.object({ currency }).strict();

/** Zero and `null` periods for a payer with no active eligible Business grant. */
export const mentionBoostCreditBalanceSchema = z
  .object({
    remainingAmountMinorUnits: minorUnits,
    currency,
    billingPeriodId: billingPeriodId.nullable(),
    periodEndsAt: z.string().check(isoDateTime()).nullable(),
  })
  .strict();
export type MentionBoostCreditBalance = z.infer<typeof mentionBoostCreditBalanceSchema>;

export const mentionBoostCreditConsumeRequestSchema = z
  .object({
    checkoutKey: mentionBoostCreditKeySchema,
    /** The `billingPeriodId` the read returned, including `null`. */
    billingPeriodId: billingPeriodId.nullable(),
    // The total is stored in a PostgreSQL integer column.
    amountMinorUnits: minorUnits.positive().max(2_147_483_647),
    currency,
  })
  .strict();
export type MentionBoostCreditConsumeRequest = z.infer<
  typeof mentionBoostCreditConsumeRequestSchema
>;

/**
 * `held`: debited, the payable remainder's outcome is not yet known to Oxy.
 * `settled`: final (no remainder, no credit, or paid). `released`: restored to its grant
 * after verified terminal nonpayment. A credit state, never evidence that cash was paid.
 */
export const MENTION_BOOST_CREDIT_STATES = ['held', 'settled', 'released'] as const;

export const mentionBoostCreditReceiptSchema = z
  .object({
    consumptionId: z.string().min(1).max(160),
    checkoutKey: mentionBoostCreditKeySchema,
    billingPeriodId: billingPeriodId.nullable(),
    currency,
    creditAmountMinorUnits: minorUnits,
    checkoutAmountMinorUnits: minorUnits,
    /** Full original allowance in USD minor units and its fixed value in `currency`. */
    grantUsdAmountMinorUnits: minorUnits.positive().nullable(),
    grantEquivalentMinorUnits: minorUnits.positive().nullable(),
    state: z.enum(MENTION_BOOST_CREDIT_STATES),
  })
  .strict();
export type MentionBoostCreditReceipt = z.infer<typeof mentionBoostCreditReceiptSchema>;

export const mentionBoostCreditResolveRequestSchema = z
  .object({
    checkoutKey: mentionBoostCreditKeySchema,
    /** `paid`: the exact Peable order is verified paid. `never_paid`: verified terminal nonpayment. */
    outcome: z.enum(['paid', 'never_paid']),
  })
  .strict();
export type MentionBoostCreditResolveRequest = z.infer<
  typeof mentionBoostCreditResolveRequestSchema
>;

/** Error codes the credit routes return in `{ error }`. */
export const MENTION_BOOST_CREDIT_ERRORS = [
  'BOOST_CREDIT_PERIOD_CHANGED',
  'BOOST_CREDIT_CURRENCY_UNSUPPORTED',
  'BOOST_CREDIT_SETTLED',
  'BOOST_CREDIT_NOT_FOUND',
  'IDEMPOTENCY_CONFLICT',
] as const;
