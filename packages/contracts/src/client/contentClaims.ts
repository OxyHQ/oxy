/**
 * Content claims (ADR 0043 D10) — the constants of the public "Report content
 * / rights claim" intake and of a claim's review, without Zod. Schemas:
 * `../contentClaims.ts`.
 *
 * Part of `@oxy.so/contracts/client`: never import `zod` here (see `./check.ts`).
 */

/** What a claim asserts. */
export const CONTENT_CLAIM_KINDS = [
  'copyright',
  'trademark',
  'privacy',
  'illegal_content',
  'other',
] as const;

export type ContentClaimKind = (typeof CONTENT_CLAIM_KINDS)[number];

/** Who the claimant is to the content. */
export const CLAIMANT_RELATIONSHIPS = [
  'rights_holder',
  'authorized_agent',
  'affected_person',
  'other',
] as const;

export type ClaimantRelationship = (typeof CLAIMANT_RELATIONSHIPS)[number];

/**
 * Why an Oxy service refers content to the claim review (ADR 0043 D14).
 *
 * A referral is a claim with no claimant: the service that hosts the content
 * hands it to Oxy's staff because it may be illegal, on a reason from this
 * closed list. `child_safety` is material that may sexualise or exploit a
 * minor: it never goes to a community jury, its owner is not sent the claim
 * email and cannot answer it with a counter-notice.
 */
export const CONTENT_REFERRAL_REASONS = ['child_safety'] as const;
export type ContentReferralReason = (typeof CONTENT_REFERRAL_REASONS)[number];

/** The bounds of one referral. */
export const CONTENT_REFERRAL_LIMITS = {
  maxFileIds: 50,
  maxFileId: 64,
  maxPageUrls: 20,
} as const;

/** The bounds of a submission. The website fills its validation messages from these. */
export const CONTENT_CLAIM_LIMITS = {
  minUrls: 1,
  maxUrls: 20,
  maxUrlLength: 2048,
  minDescription: 20,
  maxDescription: 5000,
  maxName: 200,
  maxOrganization: 200,
  maxEmail: 254,
} as const;

/**
 * Where a claim is in its review.
 *
 * `received → reviewing → actioned | rejected`; an actioned claim can be
 * answered by the content's owner (`counter_noticed`), which ends either in
 * `reinstated` (the content is served again) or `upheld` (it stays blocked).
 * A claim can also be rejected straight from `received`.
 */
export const CONTENT_CLAIM_STATES = [
  'received',
  'reviewing',
  'actioned',
  'rejected',
  'counter_noticed',
  'reinstated',
  'upheld',
] as const;

export type ContentClaimState = (typeof CONTENT_CLAIM_STATES)[number];

/** The states in which a claim is still open: its evidence is kept and its blocks can change. */
export const OPEN_CONTENT_CLAIM_STATES = [
  'received',
  'reviewing',
  'actioned',
  'counter_noticed',
] as const satisfies readonly ContentClaimState[];

/** The states a claim ends in. */
export const CLOSED_CONTENT_CLAIM_STATES = [
  'rejected',
  'reinstated',
  'upheld',
] as const satisfies readonly ContentClaimState[];

/**
 * The kinds whose claimant asserts a right in a work or a mark. Only these
 * carry the link to the original — a privacy or illegal-content report
 * asserts no ownership.
 */
export function isRightsClaim(kind: ContentClaimKind): boolean {
  return kind === 'copyright' || kind === 'trademark';
}

/**
 * A request to erase the claimant's OWN personal data (GDPR art. 17): a
 * privacy claim made by the person it is about. Oxy must answer it within one
 * month (art. 12(3)); the claim carries that deadline.
 */
export function isErasureRequest(
  kind: ContentClaimKind,
  relationship: ClaimantRelationship,
): boolean {
  return kind === 'privacy' && relationship === 'affected_person';
}

/** Days Oxy has to answer an erasure request ({@link isErasureRequest}). */
export const ERASURE_REQUEST_DEADLINE_DAYS = 30;

/**
 * Stable error codes a takedown produces elsewhere in the API. A file whose
 * bytes are on the blocklist cannot be uploaded, imported or copied by anyone
 * (HTTP 451).
 */
export const CONTENT_CLAIM_ERROR_CODES = {
  /** The submission failed validation; `fields` names each problem. */
  invalid: 'CONTENT_CLAIM_INVALID',
  /** These exact bytes were taken down after a claim and cannot be stored again. */
  contentBlocked: 'CONTENT_BLOCKED',
  /** A counter-notice failed validation; `fields` names each problem. */
  counterNoticeInvalid: 'CONTENT_CLAIM_COUNTER_NOTICE_INVALID',
  /** The files named are blocked by more than one claim: name the claim's reference. */
  counterNoticeAmbiguous: 'CONTENT_CLAIM_COUNTER_NOTICE_AMBIGUOUS',
  /** This account already sent a counter-notice for this claim. */
  counterNoticeExists: 'CONTENT_CLAIM_COUNTER_NOTICE_EXISTS',
} as const;

export type ContentClaimErrorCode =
  (typeof CONTENT_CLAIM_ERROR_CODES)[keyof typeof CONTENT_CLAIM_ERROR_CODES];

/**
 * A claim's reference as the claimant and the owner are sent it:
 * `OXY-XXXX-XXXX`, Crockford base32 (no I, L, O or U).
 */
export const CONTENT_CLAIM_REFERENCE_PATTERN = /^OXY-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

/** The bounds of an owner's counter-notice. The website fills its validation messages from these. */
export const CONTENT_CLAIM_COUNTER_NOTICE_LIMITS = {
  maxFileIds: 50,
  maxFileId: 64,
  maxName: 200,
  maxAddress: 500,
  minPhone: 5,
  maxPhone: 40,
  maxEmail: 254,
  minMaterial: 10,
  maxMaterial: 2000,
  maxLocation: 2048,
  minExplanation: 20,
  maxExplanation: 5000,
  maxSignature: 200,
} as const;

/**
 * The statements an owner's counter-notice makes, word for word — what the
 * form shows beside each box (17 U.S.C. § 512(g)(3)(C) and (D), and what Oxy
 * does with the notice). The API records {@link COUNTER_NOTICE_STATEMENT_VERSION}
 * with every notice, so the wording a person agreed to can always be told
 * apart from a later one. Change the text only together with the version.
 */
export const COUNTER_NOTICE_STATEMENTS = {
  perjury:
    'I swear, under penalty of perjury, that I have a good faith belief that the material identified above was removed or disabled as a result of a mistake or misidentification of the material to be removed or disabled.',
  jurisdiction:
    'I consent to the jurisdiction of the Federal District Court for the judicial district in which my address is located or, if my address is outside of the United States, any judicial district in which Oxy may be found.',
  serviceOfProcess:
    'I will accept service of process from the person who provided the notification of the claimed infringement, or an agent of such person.',
  disclosure:
    'I understand that Oxy sends a copy of this counter-notice, including my name and contact details, to the person who made the claim, as the law requires.',
} as const;

/** The version of {@link COUNTER_NOTICE_STATEMENTS} in force. */
export const COUNTER_NOTICE_STATEMENT_VERSION = '2026-10-16';

// ---------------------------------------------------------------------------
// DMCA § 512(c)(3) notice validation and the § 512(g) statutory clock
// (docs/moderation/legal-flows-design.md §3)
// ---------------------------------------------------------------------------

/**
 * The elements of a copyright notice 17 U.S.C. § 512(c)(3)(A) requires, as the
 * automatic validator names them and the reply to the claimant words them. The
 * order is the statute's.
 */
export const DMCA_NOTICE_ELEMENTS = [
  {
    code: 'signature',
    section: '512(c)(3)(A)(i)',
    text: 'A physical or electronic signature of the rights holder or of a person authorized to act on their behalf (your full name, matching the name you gave).',
  },
  {
    code: 'work_identification',
    section: '512(c)(3)(A)(ii)',
    text: 'Identification of the copyrighted work you claim was infringed: describe it in at least 20 characters, or give a link to the original.',
  },
  {
    code: 'material_identification',
    section: '512(c)(3)(A)(iii)',
    text: 'Identification of the infringing material, with information reasonably sufficient for Oxy to locate it: a link to an Oxy file or to a page of an Oxy application such as a Mention post (https://mention.org/p/<id>).',
  },
  {
    code: 'contact_information',
    section: '512(c)(3)(A)(iv)',
    text: 'Your contact information: your name and a working email address.',
  },
  {
    code: 'good_faith_statement',
    section: '512(c)(3)(A)(v)',
    text: 'A statement that you have a good faith belief that the use of the material in the manner complained of is not authorized by the copyright owner, its agent, or the law.',
  },
  {
    code: 'accuracy_statement',
    section: '512(c)(3)(A)(vi)',
    text: 'A statement that the information in the notice is accurate.',
  },
  {
    code: 'authority_statement',
    section: '512(c)(3)(A)(vi)',
    text: 'A statement, under penalty of perjury, that you are the owner of an exclusive right that is allegedly infringed or are authorized to act on the owner’s behalf (relationship: rights holder or authorized agent).',
  },
  {
    code: 'prior_counter_notice',
    section: '512(g)',
    text: 'These exact files were already restored after the owner’s counter-notice. A new notice cannot remove them again (17 U.S.C. § 512(g)); a court order can, and Oxy accepts one through its authority-order intake.',
  },
] as const;

export type DmcaNoticeElementCode = (typeof DMCA_NOTICE_ELEMENTS)[number]['code'];

/** Business days after a counter-notice the content is restored (§ 512(g)(2)(C): not less than 10…). */
export const DMCA_RESTORE_MIN_BUSINESS_DAYS = 10;

/** …nor more than 14, unless the claimant has filed an action. */
export const DMCA_RESTORE_MAX_BUSINESS_DAYS = 14;

/** Where a claimant sends proof of suit (the form the counter-notice copy links to). */
export const PROOF_OF_SUIT_PAGE_URL = 'https://oxy.so/transparency/legal/proof-of-suit/';

/** The statement a claimant makes with proof of suit, word for word (§ 512(g)(2)(C)). */
export const PROOF_OF_SUIT_STATEMENT =
  'I have filed an action seeking a court order to restrain the subscriber from engaging in infringing activity relating to the material on Oxy’s service that is the subject of the claim.';

/** The bounds of a proof of suit. */
export const PROOF_OF_SUIT_LIMITS = {
  maxCourt: 300,
  maxCaseNumber: 120,
  maxSignature: 200,
  maxToken: 400,
} as const;

/** Error codes the DMCA flows add. */
export const DMCA_ERROR_CODES = {
  proofOfSuitInvalid: 'PROOF_OF_SUIT_INVALID',
  proofOfSuitTooLate: 'PROOF_OF_SUIT_TOO_LATE',
} as const;
