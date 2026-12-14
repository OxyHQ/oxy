import { utf16MaxLength, utf16MinLength } from './stringChecks';
/**
 * Statements of reasons (DSA art. 17): the request an application (or Oxy
 * itself) writes one with, what a person reads, and the directives Oxy sends an
 * application when content it hosts must be restricted.
 *
 * The constants are in `./client/moderationStatements.ts`
 * (`@oxy.so/contracts/client`), re-exported here so the root entry carries the
 * whole contract. Design: `docs/moderation/legal-flows-design.md`.
 */
import { z } from 'zod';
import {
  MODERATION_DIRECTIVE_ACK_OUTCOMES,
  MODERATION_DIRECTIVE_ACTIONS,
  MODERATION_DIRECTIVE_LIMITS,
  STATEMENT_CONTEST_HANDLERS,
  STATEMENT_CONTEST_KINDS,
  STATEMENT_CONTEST_OUTCOMES,
  STATEMENT_DECISION_BASES,
  STATEMENT_EVENT_TYPES,
  STATEMENT_GROUND_KINDS,
  STATEMENT_LIMITS,
  STATEMENT_NOTICE_MODES,
  STATEMENT_REDRESS_KINDS,
  STATEMENT_RESTRICTION_TYPES,
  STATEMENT_TRIGGERS,
  type ModerationDirectiveAction,
  type StatementContestHandler,
  type StatementContestKind,
  type StatementDecisionBasis,
  type StatementEventType,
  type StatementGroundKind,
  type StatementNoticeMode,
  type StatementRedressKind,
  type StatementRestrictionType,
  type StatementTrigger,
} from './client/moderationStatements';

export {
  ACCOUNT_LEVEL_RESTRICTION_TYPES,
  MODERATION_DIRECTIVE_ACCOUNT_ENTITY,
  MODERATION_DIRECTIVE_ACK_OUTCOMES,
  MODERATION_DIRECTIVE_ACTIONS,
  MODERATION_DIRECTIVE_LIMITS,
  STATEMENT_APPEAL_URL_BASE,
  STATEMENT_CONTEST_HANDLERS,
  STATEMENT_CONTEST_KINDS,
  STATEMENT_CONTEST_OUTCOMES,
  STATEMENT_DECISION_BASES,
  STATEMENT_ERROR_CODES,
  STATEMENT_EVENT_TYPES,
  STATEMENT_GROUND_KINDS,
  STATEMENT_LIMITS,
  STATEMENT_NOTICE_MODES,
  STATEMENT_PAGE_URL_BASE,
  STATEMENT_REDRESS_KINDS,
  STATEMENT_REFERENCE_PATTERN,
  STATEMENT_RESTRICTION_TYPES,
  STATEMENT_STANDARD_REDRESS,
  STATEMENT_TRIGGERS,
  statementAppealUrl,
  statementPageUrl,
} from './client/moderationStatements';
export type {
  ModerationDirectiveAckOutcome,
  ModerationDirectiveAction,
  StatementContestHandler,
  StatementContestKind,
  StatementContestOutcome,
  StatementDecisionBasis,
  StatementErrorCode,
  StatementEventType,
  StatementGroundKind,
  StatementNoticeMode,
  StatementRedressKind,
  StatementRestrictionType,
  StatementTrigger,
} from './client/moderationStatements';

const L = STATEMENT_LIMITS;

const text = (min: number, max: number) =>
  z.string().trim().check(utf16MinLength(min)).check(utf16MaxLength(max));

const countryCode = z.string().regex(/^[A-Z]{2}$/, 'An ISO 3166-1 alpha-2 code in capitals');

const isoDate = z.string().datetime({ offset: true });

/** What a statement says was restricted. Account-level restrictions carry no `content`. */
export const statementContentSchema = z
  .object({
    entityType: text(1, 64),
    entityId: text(1, L.maxEntityId),
    fileIds: z.array(text(1, L.maxFileId)).max(L.maxFileIds).default([]),
    summary: text(1, L.maxSummary),
  })
  .strict();

export type StatementContent = z.infer<typeof statementContentSchema>;

/** The ground: a law (`illegal_content`) or the terms (`terms_violation`), never neither. */
export const statementGroundSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('illegal_content'),
      code: text(1, L.maxGroundCode),
      legal: text(1, L.maxLegalGround),
    })
    .strict(),
  z
    .object({
      kind: z.literal('terms_violation'),
      code: text(1, L.maxGroundCode),
      terms: text(1, L.maxTermsGround),
    })
    .strict(),
]);

export type StatementGround = z.infer<typeof statementGroundSchema>;

/** How the person can contest the decision. */
export const statementContestInputSchema = z
  .object({
    kind: z.enum(STATEMENT_CONTEST_KINDS),
    handler: z.enum(STATEMENT_CONTEST_HANDLERS).default('oxy'),
    /** Only for an externally hosted counter-notice form; Oxy builds the others. */
    url: z.string().url().max(2048).optional(),
    deadlineAt: isoDate.optional(),
    /** Opaque to Oxy; handed back to the application that wrote it (CrowdSource case and decision ids). */
    reference: z.record(z.string(), z.string().max(200)).optional(),
  })
  .strict();

export type StatementContestInput = z.infer<typeof statementContestInputSchema>;

/**
 * `POST /moderation/statements` — written by a first-party application (or by
 * Oxy's own flows). Strict. `idempotencyKey` makes a retry return the same
 * statement; the same key with a different body is `409`.
 */
export const statementOfReasonsCreateSchema = z
  .object({
    idempotencyKey: text(1, L.maxIdempotencyKey),
    subjectUserId: text(1, 64),
    restrictionType: z.enum(STATEMENT_RESTRICTION_TYPES),
    trigger: z.enum(STATEMENT_TRIGGERS),
    decisionBasis: z.enum(STATEMENT_DECISION_BASES),
    detectionAutomated: z.boolean(),
    decisionAutomated: z.boolean(),
    ground: statementGroundSchema,
    facts: text(1, L.maxFacts),
    content: statementContentSchema.optional(),
    territorialScope: z.array(countryCode).min(1).max(L.maxCountries).nullable().default(null),
    effectiveAt: isoDate.optional(),
    expiresAt: isoDate.nullable().default(null),
    contest: statementContestInputSchema,
    sourceType: text(1, 64),
    sourceId: text(1, 200),
    language: z
      .string()
      .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)
      .default('en'),
  })
  .strict()
  .superRefine((value, ctx) => {
    const accountLevel = value.restrictionType.startsWith('account_');
    if (accountLevel && value.content !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['content'],
        message: 'An account restriction names no content',
      });
    }
    if (!accountLevel && value.content === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['content'],
        message: 'A content restriction names the content',
      });
    }
    if (value.decisionBasis !== 'automated' && value.decisionAutomated) {
      ctx.addIssue({
        code: 'custom',
        path: ['decisionAutomated'],
        message: 'A jury, an authority or staff decision is not an automated one',
      });
    }
    if (value.decisionBasis === 'automated' && !value.decisionAutomated) {
      ctx.addIssue({
        code: 'custom',
        path: ['decisionAutomated'],
        message: 'An automated decision is automated',
      });
    }
    if (value.contest.kind === 'authority_redress' && value.decisionBasis !== 'authority') {
      ctx.addIssue({
        code: 'custom',
        path: ['contest', 'kind'],
        message: 'Only an authority decision is redressed before the authority',
      });
    }
    if (value.decisionBasis === 'authority' && value.contest.kind !== 'authority_redress') {
      ctx.addIssue({
        code: 'custom',
        path: ['contest', 'kind'],
        message: 'An authority decision is not appealable to a jury',
      });
    }
  });

export type StatementOfReasonsCreate = z.infer<typeof statementOfReasonsCreateSchema>;

/** One route of redress, as a statement lists it. */
export interface StatementRedressView {
  kind: StatementRedressKind;
  text: string;
  url: string | null;
  authority: string | null;
  memberState: string | null;
}

/** One event on a statement. */
export interface StatementEventView {
  id: string;
  type: StatementEventType;
  data: Record<string, unknown>;
  createdAt: string;
}

/** A statement as the person it is about reads it. */
export interface StatementView {
  id: string;
  reference: string;
  restrictionType: StatementRestrictionType;
  trigger: StatementTrigger;
  decisionBasis: StatementDecisionBasis;
  detectionAutomated: boolean;
  decisionAutomated: boolean;
  ground: { kind: StatementGroundKind; code: string; legal: string | null; terms: string | null };
  facts: string;
  contentSummary: string | null;
  content: {
    applicationId: string | null;
    entityType: string;
    entityId: string;
    fileIds: string[];
  } | null;
  territorialScope: string[] | null;
  effectiveAt: string;
  expiresAt: string | null;
  contest: {
    kind: StatementContestKind;
    handler: StatementContestHandler;
    url: string | null;
    deadlineAt: string | null;
    /** Present for the application that wrote the statement only. */
    reference: Record<string, string> | null;
    /** Whether `POST …/appeal` can be called now (handler `oxy`, open, none yet). */
    appealable: boolean;
  };
  redress: StatementRedressView[];
  notice: StatementNoticeMode;
  language: string;
  events: StatementEventView[];
  createdAt: string;
}

/** `201` / `200` to a creation. */
export interface StatementCreatedResponse {
  id: string;
  reference: string;
  contest: { kind: StatementContestKind; handler: StatementContestHandler; url: string | null };
  delivery: { inApp: boolean; email: 'queued' | 'no_address' | 'withheld' };
  replayed: boolean;
}

/** `GET /moderation/statements`. */
export interface StatementListResponse {
  statements: StatementView[];
  nextCursor: string | null;
}

/** `POST /moderation/statements/:id/events`. */
export const statementEventCreateSchema = z
  .object({
    idempotencyKey: text(1, L.maxIdempotencyKey),
    type: z.enum([
      'contest_opened',
      'contest_decided',
      'restriction_lifted',
    ] as const satisfies readonly StatementEventType[]),
    data: z
      .object({
        outcome: z.enum(STATEMENT_CONTEST_OUTCOMES).optional(),
        factsSummary: text(1, L.maxFacts).optional(),
      })
      .strict()
      .default({}),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.type === 'contest_decided' && value.data.outcome === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['data', 'outcome'],
        message: 'A decision has an outcome',
      });
    }
  });

export type StatementEventCreate = z.infer<typeof statementEventCreateSchema>;

/** `POST /moderation/statements/:id/appeal`. */
export const statementAppealSchema = z
  .object({ statement: text(1, L.maxAppealStatement).optional() })
  .strict();

export type StatementAppeal = z.infer<typeof statementAppealSchema>;

// ---------------------------------------------------------------------------
// Directives
// ---------------------------------------------------------------------------

const D = MODERATION_DIRECTIVE_LIMITS;

/** One directive, as the application that must act reads it. */
export interface ModerationDirectiveView {
  id: string;
  action: ModerationDirectiveAction;
  entityType: string;
  entityId: string;
  scopeCountries: string[] | null;
  sourceType: string;
  sourceId: string;
  /** The statement the author is told with; null while the author is not yet known. */
  statementId: string | null;
  effectiveAt: string;
  expiresAt: string | null;
  supersedesId: string | null;
  acknowledgedAt: string | null;
  createdAt: string;
}

/** `GET /moderation/directives`. */
export interface ModerationDirectiveListResponse {
  directives: ModerationDirectiveView[];
  nextCursor: string | null;
}

/** `GET /moderation/directives` query. */
export const moderationDirectiveQuerySchema = z
  .object({
    after: text(1, 64).optional(),
    active: z.enum(['true', 'false']).optional(),
    limit: z.coerce.number().int().min(1).max(D.maxPage).default(D.defaultPage),
  })
  .strict();

export type ModerationDirectiveQuery = z.infer<typeof moderationDirectiveQuerySchema>;

/** `POST /moderation/directives/:id/ack`. */
export const moderationDirectiveAckSchema = z
  .object({
    outcome: z.enum(MODERATION_DIRECTIVE_ACK_OUTCOMES),
    appliedAt: isoDate.optional(),
    /** For a directive about a page: who wrote it, so Oxy can tell them. */
    author: z
      .object({ userId: text(1, 64) })
      .strict()
      .optional(),
    /** For a directive about a page: the Oxy files it shows, so their bytes are blocked too. */
    files: z
      .array(z.object({ fileId: text(1, STATEMENT_LIMITS.maxFileId) }).strict())
      .max(D.maxAckFiles)
      .default([]),
  })
  .strict();

export type ModerationDirectiveAck = z.infer<typeof moderationDirectiveAckSchema>;
