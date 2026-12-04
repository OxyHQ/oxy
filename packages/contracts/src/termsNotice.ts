/**
 * The advance notice of a Terms & Privacy Policy change — the wire contract.
 *
 * The API has retired the in-app notice and answers `notice: null`; the shapes
 * stay because shipped apps and the published SDK use them.
 *
 * Platform-agnostic — zod only. ESM-safe (no `require()`).
 */

import { z } from 'zod';
import { utf16MaxLength, utf16MinLength } from './stringChecks';

export {
  OXY_PRIVACY_URL,
  OXY_TERMS_NOTICE_PERIOD_DAYS,
  OXY_TERMS_URL,
  OXY_TERMS_VERSION,
} from './client/termsNotice';

export const termsNoticeSchema = z.object({
  /** The announced version, `YYYY-MM-DD`. */
  version: z.string(),
  termsUrl: z.string(),
  privacyUrl: z.string(),
  /** When this account was first given the notice. */
  noticedAt: z.string(),
  /** From when the version applies to this account. */
  effectiveAt: z.string(),
  /** When the person closed the in-app notice, or null. */
  dismissedAt: z.string().nullable(),
  /** When the account accepted the version (at sign-up), or null. */
  acceptedAt: z.string().nullable(),
});
export type TermsNotice = z.infer<typeof termsNoticeSchema>;

/** `GET /users/me/terms-notice`. `notice` is null when there is none to show. */
export const termsNoticeStateSchema = z.object({
  notice: termsNoticeSchema.nullable(),
});
export type TermsNoticeState = z.infer<typeof termsNoticeStateSchema>;

/** `POST /users/me/terms-notice/dismiss`: the version the person was shown. */
export const dismissTermsNoticeInputSchema = z.object({
  version: z.string().check(utf16MinLength(1)).check(utf16MaxLength(64)),
});
export type DismissTermsNoticeInput = z.infer<typeof dismissTermsNoticeInputSchema>;
