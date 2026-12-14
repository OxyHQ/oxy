/**
 * Statements of reasons (DSA art. 17) — the constants, without Zod. Schemas:
 * `../moderationStatements.ts`.
 *
 * A statement of reasons is what Oxy and every Oxy application owe a person
 * whose content or account was restricted: what, why, on what ground, how the
 * decision was taken, and how to contest it. The design, the state of each
 * trigger and the contract an application implements are in
 * `docs/moderation/legal-flows-design.md`.
 *
 * Part of `@oxy.so/contracts/client`: never import `zod` here (see `./check.ts`).
 */

/** What was done (DSA art. 17(1)(a), (c), (d)). */
export const STATEMENT_RESTRICTION_TYPES = [
  'content_removed',
  'content_disabled',
  'content_demoted',
  'content_geo_restricted',
  'account_limited',
  'account_suspended',
  'account_terminated',
] as const;

export type StatementRestrictionType = (typeof STATEMENT_RESTRICTION_TYPES)[number];

/** The restrictions that act on an account, not on a piece of content. */
export const ACCOUNT_LEVEL_RESTRICTION_TYPES = [
  'account_limited',
  'account_suspended',
  'account_terminated',
] as const satisfies readonly StatementRestrictionType[];

/** Why a statement exists: the event that restricted something. */
export const STATEMENT_TRIGGERS = [
  'jury_verdict',
  'content_claim',
  'file_block',
  'authority_order',
  'repeat_infringer',
  'application_decision',
] as const;

export type StatementTrigger = (typeof STATEMENT_TRIGGERS)[number];

/** Who decided (art. 17(3)(c)): a machine, a jury of people, an authority, or Oxy staff. */
export const STATEMENT_DECISION_BASES = ['automated', 'jury', 'authority', 'staff'] as const;

export type StatementDecisionBasis = (typeof STATEMENT_DECISION_BASES)[number];

/** Art. 17(3)(d) illegal content, or (e) incompatibility with the terms. */
export const STATEMENT_GROUND_KINDS = ['illegal_content', 'terms_violation'] as const;

export type StatementGroundKind = (typeof STATEMENT_GROUND_KINDS)[number];

/** How a person can contest it. `authority_redress` is NOT an appeal Oxy hears. */
export const STATEMENT_CONTEST_KINDS = [
  'jury_appeal',
  'counter_notice',
  'authority_redress',
  'none',
] as const;

export type StatementContestKind = (typeof STATEMENT_CONTEST_KINDS)[number];

/**
 * Who opens the jury case of a `jury_appeal`: `oxy` (the statement's own
 * `POST /moderation/statements/:id/appeal`) or `application` (the application
 * that holds the CrowdSource case, which Oxy cannot appeal on its behalf).
 */
export const STATEMENT_CONTEST_HANDLERS = ['oxy', 'application'] as const;

export type StatementContestHandler = (typeof STATEMENT_CONTEST_HANDLERS)[number];

/** Whether the person is told now, later, or not (an authority order may forbid it). */
export const STATEMENT_NOTICE_MODES = ['deliver', 'delayed', 'withheld'] as const;

export type StatementNoticeMode = (typeof STATEMENT_NOTICE_MODES)[number];

/** Art. 17(3)(f): the routes of redress a statement lists. */
export const STATEMENT_REDRESS_KINDS = [
  'internal_appeal',
  'counter_notice',
  'authority',
  'out_of_court',
  'court',
] as const;

export type StatementRedressKind = (typeof STATEMENT_REDRESS_KINDS)[number];

/** What happened to a statement after it was written (`statement_of_reasons_events`). */
export const STATEMENT_EVENT_TYPES = [
  'contest_opened',
  'contest_decided',
  'restriction_lifted',
  'notice_released',
] as const;

export type StatementEventType = (typeof STATEMENT_EVENT_TYPES)[number];

/** How a contest ended. */
export const STATEMENT_CONTEST_OUTCOMES = ['upheld', 'overturned', 'inconclusive'] as const;

export type StatementContestOutcome = (typeof STATEMENT_CONTEST_OUTCOMES)[number];

/** `SOR-XXXX-XXXX`, Crockford base32 (no I, L, O or U). */
export const STATEMENT_REFERENCE_PATTERN = /^SOR-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

/** The bounds of a statement. */
export const STATEMENT_LIMITS = {
  maxIdempotencyKey: 200,
  maxFacts: 2000,
  maxSummary: 500,
  maxGroundCode: 120,
  maxLegalGround: 1000,
  maxTermsGround: 1000,
  maxEntityId: 200,
  maxFileIds: 50,
  maxFileId: 64,
  maxCountries: 250,
  maxAppealStatement: 2000,
  maxContestReference: 4000,
  maxRedressText: 1000,
} as const;

/** Error codes the statement API answers with. */
export const STATEMENT_ERROR_CODES = {
  idempotencyConflict: 'STATEMENT_IDEMPOTENCY_CONFLICT',
  subjectNotFound: 'SUBJECT_NOT_FOUND',
  notAppealableHere: 'STATEMENT_NOT_APPEALABLE_HERE',
  appealExists: 'STATEMENT_APPEAL_EXISTS',
  appealClosed: 'STATEMENT_APPEAL_CLOSED',
} as const;

export type StatementErrorCode = (typeof STATEMENT_ERROR_CODES)[keyof typeof STATEMENT_ERROR_CODES];

/**
 * The Mention appeal screen every statement's jury appeal opens
 * (`packages/frontend/app/moderation/appeal/[id].bloom` in Mention). `statementId`
 * is the statement's `id`, never its `reference`.
 */
export const STATEMENT_APPEAL_URL_BASE = 'https://mention.org/moderation/appeal/';

/** The page a person without the appeal screen can read their statement on. */
export const STATEMENT_PAGE_URL_BASE = 'https://oxy.so/transparency/statements/';

/** The deep link of the appeal screen for one statement. */
export function statementAppealUrl(statementId: string): string {
  return `${STATEMENT_APPEAL_URL_BASE}${encodeURIComponent(statementId)}`;
}

/** The deep link of the statement itself, as the notification carries it. */
export function statementPageUrl(reference: string): string {
  return `${STATEMENT_PAGE_URL_BASE}${encodeURIComponent(reference)}`;
}

/**
 * The text of the two redress routes every statement lists besides its own
 * (art. 17(3)(f)): out-of-court settlement (art. 21) and a court.
 */
export const STATEMENT_STANDARD_REDRESS = {
  out_of_court:
    'You may also use an out-of-court dispute settlement body certified under art. 21 of the Digital Services Act. The list of certified bodies is published by the European Commission.',
  court:
    'You may bring the decision before a court of competent jurisdiction. This does not depend on any other step.',
} as const;

// ---------------------------------------------------------------------------
// Directives: what Oxy tells an application to do with content it hosts
// ---------------------------------------------------------------------------

/**
 * What an application must do with an entity (`GET /moderation/directives`).
 * `restrict` makes it unreadable for everyone; `geo_restrict` for readers in
 * `scopeCountries`; `restore` undoes the directive `supersedesId` names.
 */
export const MODERATION_DIRECTIVE_ACTIONS = ['restrict', 'geo_restrict', 'restore'] as const;

export type ModerationDirectiveAction = (typeof MODERATION_DIRECTIVE_ACTIONS)[number];

/** What an application answers a directive with. */
export const MODERATION_DIRECTIVE_ACK_OUTCOMES = ['applied', 'already', 'not_found'] as const;

export type ModerationDirectiveAckOutcome = (typeof MODERATION_DIRECTIVE_ACK_OUTCOMES)[number];

/** `entity_type` of a directive about an account rather than a piece of content. */
export const MODERATION_DIRECTIVE_ACCOUNT_ENTITY = 'account';

/** The bounds of a directive and its acknowledgement. */
export const MODERATION_DIRECTIVE_LIMITS = {
  maxPage: 200,
  defaultPage: 100,
  maxEntityType: 64,
  maxEntityId: 200,
  maxAckFiles: 50,
} as const;
