import { utf16MaxLength, utf16MinLength } from '@oxy.so/contracts';
import { z } from 'zod';
import { EMAIL_DOMAIN } from '../config/email.config';

/** One header line: every control character and run of whitespace becomes one space. */
const headerText = (max: number) =>
  z
    .string()
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is what this pattern is for
    .transform((value) => value.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim())
    .pipe(z.string().check(utf16MaxLength(max)));

const address = z.string().trim().toLowerCase().email().check(utf16MaxLength(254));

/** A Message-ID somebody else wrote: one token, because it is copied into a header. */
const foreignMessageId = z
  .string()
  .trim()
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is what this pattern is for
  .regex(/^[^\s\u0000-\u001f\u007f-\u009f]{1,998}$/);

/** The Message-ID this email leaves under: always one of Oxy's own. */
const ownMessageId = z
  .string()
  .trim()
  .regex(/^<[A-Za-z0-9._-]{1,128}@[A-Za-z0-9.-]{1,253}>$/)
  .refine(
    (value) => value.toLowerCase().endsWith(`@${EMAIL_DOMAIN.toLowerCase()}>`),
    `messageId must be on ${EMAIL_DOMAIN}`,
  );

/** POST /support/email. Whether `from` is a support address is the service's 422. */
export const supportEmailSchema = z
  .object({
    from: address,
    fromName: headerText(100).optional(),
    to: z.object({ address, name: headerText(200).optional() }).strict(),
    subject: headerText(998).pipe(z.string().check(utf16MinLength(1))),
    text: z
      .string()
      .check(utf16MaxLength(100_000))
      .refine((value) => value.trim().length > 0, 'text is empty')
      .refine((value) => !value.includes('\u0000'), 'text contains a NUL character'),
    messageId: ownMessageId,
    inReplyTo: foreignMessageId.nullish(),
    references: z.array(foreignMessageId).max(100).default([]),
  })
  .strict();

export type SupportEmailBody = z.infer<typeof supportEmailSchema>;

/** The `Idempotency-Key` header. Gemies sends the email's Message-ID. */
export const supportEmailIdempotencyKeySchema = z
  .string()
  .trim()
  .regex(/^[\x21-\x7e]{1,255}$/);

/** What `POST /support/email` answers. */
export const supportEmailResponseSchema = z.object({
  accepted: z.literal(true),
  /** True when this answers an earlier request with the same `Idempotency-Key`. */
  replayed: z.boolean(),
});
