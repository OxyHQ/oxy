/**
 * Orders from public authorities (DSA art. 9 and 10) — the constants, without Zod.
 * Schemas: `../authorityOrders.ts`. Design: docs/moderation/legal-flows-design.md §2.
 *
 * Part of `@oxy.so/contracts/client`: never import `zod` here (see `./check.ts`).
 */

/** Art. 9: act against illegal content. Art. 10: provide information about a recipient. */
export const AUTHORITY_ORDER_KINDS = ['illegal_content', 'information'] as const;
export type AuthorityOrderKind = (typeof AUTHORITY_ORDER_KINDS)[number];

/** Where an order is: applied by the system alone, with nobody to review it. */
export const AUTHORITY_ORDER_STATES = [
  'received',
  'applying',
  'applied',
  'confirmed',
  'rejected',
] as const;
export type AuthorityOrderState = (typeof AUTHORITY_ORDER_STATES)[number];

/**
 * What an art. 9 order does: restrict the content in the territory it names
 * (`geo_restrict`, the default), or remove it everywhere (`remove`, which the order
 * must justify).
 */
export const AUTHORITY_ORDER_ACTIONS = ['geo_restrict', 'remove'] as const;
export type AuthorityOrderAction = (typeof AUTHORITY_ORDER_ACTIONS)[number];

/** Whether the order lets Oxy tell the person (art. 9(5), 10(5)): now, later, or never. */
export const AUTHORITY_ORDER_NOTICE_MODES = ['allowed', 'delayed', 'prohibited'] as const;
export type AuthorityOrderNoticeMode = (typeof AUTHORITY_ORDER_NOTICE_MODES)[number];

/** What the authority's registry entry says it is. */
export const AUTHORITY_KINDS = ['court', 'administrative', 'dsc'] as const;
export type AuthorityKind = (typeof AUTHORITY_KINDS)[number];

/** `ORD-XXXX-XXXX`, Crockford base32 (no I, L, O or U). */
export const AUTHORITY_ORDER_REFERENCE_PATTERN =
  /^ORD-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

/** The country value that means "everywhere" in a geo-restriction. */
export const GEO_RESTRICTION_WORLDWIDE = '*';

export const AUTHORITY_ORDER_LIMITS = {
  maxTargets: 20,
  maxUrl: 2048,
  maxOrderReference: 200,
  maxLegalBasis: 1000,
  maxReasons: 3000,
  maxJustification: 1000,
  maxInformationRequested: 2000,
  maxCountries: 60,
} as const;

/** Error codes the intake answers with. */
export const AUTHORITY_ORDER_ERROR_CODES = {
  notRegistered: 'AUTHORITY_NOT_REGISTERED',
  kindNotAllowed: 'AUTHORITY_ORDER_KIND_NOT_ALLOWED',
  subjectNotFound: 'AUTHORITY_ORDER_SUBJECT_NOT_FOUND',
} as const;
