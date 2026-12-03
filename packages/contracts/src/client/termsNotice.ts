/**
 * The published Terms & Conditions / Privacy Policy version and where to read
 * them, without Zod. Schemas: `../termsNotice.ts`.
 *
 * Part of `@oxy.so/contracts/client`: never import `zod` here (see `./check.ts`).
 */

/**
 * The version of the unified Oxy Terms & Privacy Policy now published: their
 * "Last updated" date. Bump it when a change that matters is published, and
 * every existing account gets a new advance notice.
 */
export const OXY_TERMS_VERSION = '2026-12-02';

export const OXY_TERMS_URL = 'https://oxy.so/transparency/legal/terms/';

export const OXY_PRIVACY_URL = 'https://oxy.so/transparency/legal/privacy/';

/**
 * How long before a new version applies to an existing account that the account
 * is told about it (Terms §20.1).
 */
export const OXY_TERMS_NOTICE_PERIOD_DAYS = 30;
