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
  /** Waiting for Oxy to verify who sent it; NOTHING is applied and nobody is told. */
  'pending_verification',
  /** Missing an element art. 9(2) / 10(2) requires; NOTHING is applied until it arrives. */
  'needs_information',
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

/**
 * Where the check of the sender stands. An order is applicable only when the sender's identity is
 * established (an official mailbox on the authority's own domain, or a valid eIDAS qualified
 * signature) AND a callback through the authority's PUBLISHED contact was recorded: `verified`.
 */
export const AUTHORITY_VERIFICATION_STATUSES = [
  'unverified',
  'email_domain_matched',
  'eidas_signature_valid',
  'callback_confirmed',
  'verified',
  'rejected',
] as const;
export type AuthorityVerificationStatus = (typeof AUTHORITY_VERIFICATION_STATUSES)[number];

/** Where a callback's contact comes from. Only the registry: never the order. */
export const AUTHORITY_CALLBACK_CONTACT_SOURCES = ['registry'] as const;

/**
 * What an order must state (DSA art. 9(2), art. 10(2)) and the sender is told is missing when it does
 * not: the code, and the words of the reply.
 */
export const AUTHORITY_ORDER_ELEMENTS = [
  {
    code: 'legal_basis',
    text: 'The legal basis of the order: the provision of Union or national law it rests on (art. 9(2)(a)(i), art. 10(2)(a)(i)).',
  },
  {
    code: 'statement_of_reasons',
    text: 'The statement of reasons: why the content is illegal, or why the information is needed (art. 9(2)(a)(ii), art. 10(2)(a)(ii)).',
  },
  {
    code: 'territorial_scope',
    text: 'The territorial scope of the order: the countries it covers, not more than strictly necessary (art. 9(2)(b)).',
  },
  {
    code: 'content_identification',
    text: 'Clear identification of the content: one or more exact links to an Oxy file or to a page of an Oxy application such as a Mention post, that Oxy can locate (art. 9(2)(a)(iv)).',
  },
  {
    code: 'redress_information',
    text: 'The redress mechanisms available to Oxy and to the person concerned (art. 9(2)(a)(v), art. 10(2)(a)(v)).',
  },
  {
    code: 'information_sought',
    text: 'The information the order asks for (art. 10(2)(a)).',
  },
  {
    code: 'recipient_identification',
    text: 'The recipient the order is about, by exactly one of the account’s handle or id, matching an Oxy account (art. 10(2)(a)).',
  },
] as const;
export type AuthorityOrderElementCode = (typeof AUTHORITY_ORDER_ELEMENTS)[number]['code'];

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
  maxRedress: 2000,
  maxAuthorityName: 300,
  maxNote: 500,
  maxDomains: 20,
} as const;

/** Error codes the intake answers with. */
export const AUTHORITY_ORDER_ERROR_CODES = {
  notRegistered: 'AUTHORITY_NOT_REGISTERED',
  kindNotAllowed: 'AUTHORITY_ORDER_KIND_NOT_ALLOWED',
  subjectNotFound: 'AUTHORITY_ORDER_SUBJECT_NOT_FOUND',
  notAwaitingInformation: 'AUTHORITY_ORDER_NOT_AWAITING_INFORMATION',
  authorityNotRegistered: 'AUTHORITY_NOT_REGISTERED_FOR_CALLBACK',
  authorityExists: 'AUTHORITY_ALREADY_REGISTERED',
  notPending: 'AUTHORITY_ORDER_NOT_PENDING',
} as const;
