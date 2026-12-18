/**
 * One-time credit packs an Oxy product sells on Oxy's own Peable merchant:
 * the catalogue entry that prices them and the wire contract of
 * `/billing/credit-packs/:productId` (docs/products/credit-packs.md).
 */
import { integerCheck, isoDateTime, safeNumberCheck, urlCheck } from '@oxy.so/contracts';
import { z } from 'zod';

/** The pack id of an amount the payer chooses, priced by `customAmount`. */
export const CUSTOM_CREDIT_PACK_ID = 'custom';
/** The currencies a product's credit packs may be sold in: one per product, in the catalogue. */
export const CREDIT_PACK_CURRENCIES = ['EUR', 'USD'] as const;
export type CreditPackCurrency = (typeof CREDIT_PACK_CURRENCIES)[number];
const currency = z.enum(CREDIT_PACK_CURRENCIES);

/** The smallest charge either side of the catalogue may quote, in minor units of its currency. */
const MINIMUM_MINOR_UNITS = 50;
const MAXIMUM_MINOR_UNITS = 100_000;

const positiveInteger = z.number().check(integerCheck()).positive().check(safeNumberCheck());
const productId = z.string().regex(/^[a-z0-9_]{1,64}$/);
const packId = z.string().regex(/^[a-z0-9_]{1,64}$/);
const operationKey = z.string().regex(/^[A-Za-z0-9_-]{8,160}$/);
/** Identifies the consent wording and terms the payer accepted. */
const termsVersion = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/);
const country = z.string().regex(/^[A-Z]{2}$/);
const amountMinorUnits = positiveInteger.min(MINIMUM_MINOR_UNITS).max(MAXIMUM_MINOR_UNITS);

const creditPackSchema = z
  .object({
    packId: packId.refine((value) => value !== CUSTOM_CREDIT_PACK_ID, 'Reserved pack id'),
    version: positiveInteger,
    credits: positiveInteger,
    amountMinorUnits,
  })
  .strict();

const customAmountSchema = z
  .object({
    version: positiveInteger,
    minCredits: positiveInteger,
    maxCredits: positiveInteger,
    /** Tax-inclusive minor units of the product's currency per 1,000 credits; a total rounds up
     * to one minor unit. */
    amountMinorUnitsPerThousandCredits: positiveInteger,
  })
  .strict();

export type CustomCreditAmount = z.infer<typeof customAmountSchema>;

export function customCreditAmountMinorUnits(custom: CustomCreditAmount, credits: number): number {
  return Math.ceil((credits * custom.amountMinorUnitsPerThousandCredits) / 1000);
}

/** One product's credit packs in the billing catalogue. */
export const creditPackProductSchema = z
  .object({
    /** A `products[]` entry of the same catalogue. */
    productId,
    /** What every pack and the custom amount of this product are priced and charged in. */
    currency,
    taxCode: z.string().regex(/^txcd_[0-9]{8}$/),
    returnUrl: z
      .string()
      .check(urlCheck())
      .refine((value) => new URL(value).protocol === 'https:'),
    termsVersion,
    /** The launch switch: no new order is created while it is false. */
    purchasesEnabled: z.boolean(),
    /** Whether an EU consumer may be charged (EU VAT registration in place). */
    euConsumerChargesEnabled: z.boolean(),
    packs: z.array(creditPackSchema).min(1).max(12),
    customAmount: customAmountSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.packs.map((pack) => pack.packId)).size !== value.packs.length)
      context.addIssue({ code: 'custom', message: 'Credit pack ids must be unique' });
    const custom = value.customAmount;
    if (!custom) return;
    if (
      custom.minCredits > custom.maxCredits ||
      customCreditAmountMinorUnits(custom, custom.minCredits) < MINIMUM_MINOR_UNITS ||
      customCreditAmountMinorUnits(custom, custom.maxCredits) > MAXIMUM_MINOR_UNITS
    )
      context.addIssue({ code: 'custom', message: 'Custom credit amount bounds are invalid' });
  });

export type CreditPackProduct = z.infer<typeof creditPackProductSchema>;

const availability = z.enum(['available', 'unavailable']);

export const creditPackPublicationSchema = z
  .object({
    schemaVersion: z.literal(1),
    productId: z.string(),
    purchase: availability,
    euPurchase: availability.describe('Whether an EU consumer may buy.'),
    currency,
    taxTreatment: z.literal('inclusive'),
    termsVersion: termsVersion.nullable(),
    packs: z.array(creditPackSchema),
    customAmount: customAmountSchema.nullable(),
  })
  .strict();

export type CreditPackPublication = z.infer<typeof creditPackPublicationSchema>;

export const creditPackProductParamsSchema = z.object({ productId }).strict();
export const creditPackOrderParamsSchema = z.object({ productId, operationKey }).strict();

export const creditPackCheckoutRequestSchema = z
  .object({
    packId,
    packVersion: positiveInteger,
    credits: positiveInteger,
    idempotencyKey: operationKey,
    /** The billing country the payer declares. */
    country,
    review: z
      .object({
        immediateStart: z.literal(true),
        termsVersion,
        amountMinorUnits,
        currency,
      })
      .strict(),
  })
  .strict();

export type CreditPackCheckoutRequest = z.infer<typeof creditPackCheckoutRequestSchema>;

export const creditPackOrderStatusSchema = z
  .object({
    state: z.enum(['pending', 'fulfilled', 'closed']),
    closedReason: z
      .enum(['unpaid', 'country_unavailable', 'country_manual_refund'])
      .optional()
      .describe('Why a closed order granted nothing.'),
    intentId: z.string().uuid(),
    operationKey,
    accountId: z.string(),
    productId,
    packId,
    packVersion: positiveInteger,
    credits: positiveInteger,
    amountMinorUnits: positiveInteger,
    currency,
    paidAt: z.string().check(isoDateTime()).optional(),
  })
  .strict();

export const creditPackCheckoutResultSchema = creditPackOrderStatusSchema.extend({
  checkoutUrl: z
    .string()
    .check(urlCheck())
    .optional()
    .describe('Hosted checkout for an open pending order.'),
});
