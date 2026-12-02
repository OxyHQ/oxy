import { integerCheck, isoDateTime, safeNumberCheck, urlCheck } from '@oxy.so/contracts';
import { z } from 'zod';

export const mentionBoostTermsVersionSchema = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/);
const boostOperationKey = z.string().regex(/^[A-Za-z0-9_-]{8,160}$/);
export const mentionBoostCheckoutParamsSchema = z
  .object({ operationKey: boostOperationKey })
  .strict();
export const mentionBoostCheckoutRequestSchema = z
  .object({
    postId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
    amount: z
      .number()
      .positive()
      .refine((value) => /^\d+(?:\.\d{1,2})?$/.test(String(value))),
    currency: z.literal('EUR'),
    political: z.literal(false),
    idempotencyKey: boostOperationKey,
    review: z
      .object({
        immediateStart: z.literal(true),
        termsVersion: mentionBoostTermsVersionSchema,
        amountMinorUnits: z.number().check(integerCheck()).check(safeNumberCheck()).positive(),
        currency: z.literal('EUR'),
      })
      .strict(),
  })
  .strict();

export type MentionBoostCheckoutRequest = z.infer<typeof mentionBoostCheckoutRequestSchema>;

export const mentionBoostWithdrawalRequestSchema = z
  .object({
    operationKey: boostOperationKey,
    withdrawalId: boostOperationKey,
    undeliveredAmountMicros: z.number().check(integerCheck()).min(1).max(500_000_000),
    requestedAt: z.string().check(isoDateTime()),
  })
  .strict();

export type MentionBoostWithdrawalRequest = z.infer<typeof mentionBoostWithdrawalRequestSchema>;

export const mentionBoostCheckoutInformationSchema = z
  .object({
    termsVersion: mentionBoostTermsVersionSchema,
    currency: z.literal('EUR'),
    minAmountMinorUnits: z.number().check(integerCheck()).positive(),
    maxAmountMinorUnits: z.number().check(integerCheck()).positive(),
  })
  .strict();

export const mentionBoostCheckoutStatusSchema = z
  .object({
    state: z.enum(['pending', 'fulfilled', 'closed']),
    intentId: z.string().uuid(),
    operationKey: boostOperationKey,
    accountId: z.string(),
    postId: mentionBoostCheckoutRequestSchema.shape.postId,
    amount: mentionBoostCheckoutRequestSchema.shape.amount,
    currency: z.literal('EUR'),
    paidAt: z
      .string()
      .check(isoDateTime())
      .optional()
      .describe('First verified settlement time for a fulfilled order.'),
    withdrawalDeadline: z
      .string()
      .check(isoDateTime())
      .optional()
      .describe('Withdrawal deadline for a fulfilled order.'),
  })
  .strict();

export const mentionBoostCheckoutResultSchema = mentionBoostCheckoutStatusSchema.extend({
  checkoutUrl: z
    .string()
    .check(urlCheck())
    .optional()
    .describe('Hosted checkout for an open pending order.'),
});

export const mentionBoostWithdrawalReceiptSchema = z
  .object({
    operationKey: boostOperationKey,
    withdrawalId: boostOperationKey,
    requestedAt: z.string().check(isoDateTime()),
    refundAmountMinorUnits: z.number().check(integerCheck()).nonnegative(),
    currency: z.literal('EUR'),
    state: z.enum(['pending', 'refunded', 'manual_review']),
  })
  .strict();
