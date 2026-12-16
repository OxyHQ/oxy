import { integerCheck } from './numberChecks';
import { utf16MaxLength, utf16MinLength } from './stringChecks';
/**
 * Oxy Trust — ethos API contracts.
 *
 * SINGLE SOURCE OF TRUTH for the ethos ledger's wire shapes: the closed
 * value sets (`ETHOS_CATEGORIES`, `TRUST_TIERS`, …), the response entities
 * (`EthosTransaction`, the two balance views, `EthosRule`, the
 * leaderboard entry) and the award body. The API validates its OUTPUT against these schemas and its
 * INPUT with the same request schemas the SDK's input types are derived from;
 * `@oxy.so/core`'s ethos mixin imports every type from here rather than
 * declaring its own.
 *
 * Why this module exists: the balance endpoint was view-split server-side
 * without the SDK type moving with it, and for hours the SDK affirmatively
 * type-checked a read of `balance.reliability.reportAccuracyScore` against a
 * response that no longer carried `reliability`. Nothing structural connected
 * the API's hand-written serializers (which returned `Record<string, unknown>`)
 * to the SDK's interfaces — only human attention. With the serializers
 * annotated against these definitions, that divergence is a build failure.
 *
 * Design anchors:
 *  - **Ids are strings, timestamps are ISO 8601 strings.** The server holds
 *    `ObjectId`s and `Date`s; every serializer converts at the boundary, so a
 *    `Date` leaking into a field this module types as `string` fails to compile.
 *  - **The balance has two views, and the union is the contract.** See
 *    {@link EthosBalanceView} — the compile-time assertions below are what
 *    stop the private view's fields becoming reachable on a stranger's balance.
 *  - **The closed value sets live here, not beside the database schema.** The
 *    API's column enums and the SDK's unions are the same `as const` tuple, so a
 *    seventh category cannot be added on one side only.
 *
 * The response entities are declared as explicit `interface`s with their runtime
 * schemas annotated `z.ZodType<Interface>`, following `./links` and
 * `./userResponse`: a `z.infer<>` of a nested-object schema can degrade to `{}`
 * under a consumer's `moduleResolution: "node"` (node10) resolution, while a
 * literal interface emits the field types verbatim in the `.d.ts` and survives
 * both `node` and `bundler`.
 *
 * Platform-agnostic — zod only, no react/react-native/expo. ESM-safe (no
 * `require()`).
 */

import { z } from 'zod';
import { type UserNameResponse, userNameSchema } from './userResponse';
import {
  type EthosConduct,
  type EthosContextualInfluence,
  type EthosContribution,
  type EthosPersonhood,
  type EthosReporting,
  type EthosReviewing,
  ethosConductSchema,
  ethosContextualInfluenceSchema,
  ethosContributionSchema,
  ethosPersonhoodSchema,
  ethosReportingSchema,
  ethosReviewingSchema,
} from './moderationEthos';
// The Zod-free half of this contract lives in `./client/` (`@oxy.so/contracts/client`);
// it is re-exported here so the root entry is unchanged.
import { isFullEthosBalance } from './client/ethos';
export { isFullEthosBalance } from './client/ethos';

/* -------------------------------------------------------------------------- */
/*  Closed value sets                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Category bucket an ethos transaction falls into. Drives the per-category
 * balance breakdown; every rule and transaction carries exactly one.
 *
 * - `content`    — posts, comments, media a user authored.
 * - `social`     — follows, likes, social interactions.
 * - `trust`      — identity / verification / trust-graph signals.
 * - `moderation` — reports filed, moderation actions, review outcomes.
 * - `physical`   — real-world signals (event check-ins, verified purchases).
 * - `penalty`    — negative adjustments for abuse / policy violations.
 * - `other`      — anything that does not fit the buckets above.
 */
export const ETHOS_CATEGORIES = [
  'content',
  'social',
  'trust',
  'moderation',
  'physical',
  'penalty',
  'other',
] as const;

export type EthosCategory = (typeof ETHOS_CATEGORIES)[number];

export const ethosCategorySchema = z.enum(ETHOS_CATEGORIES);

/**
 * Transaction lifecycle status.
 *
 * - `active`   — counts toward the balance.
 * - `reversed` — superseded by a compensating reversal transaction (written
 *                only by policy-driven code, never by a person); the pair nets
 *                to zero.
 */
export const ETHOS_TRANSACTION_STATUSES = ['active', 'reversed'] as const;

export type EthosTransactionStatus = (typeof ETHOS_TRANSACTION_STATUSES)[number];

export const ethosTransactionStatusSchema = z.enum(ETHOS_TRANSACTION_STATUSES);

/**
 * Trust tiers, lowest → highest trust, plus the punitive `restricted`.
 *
 * Publicly visible: this is the contribution ladder the ethos system
 * exists to publish. Note it doubles as the sanction marker — a `restricted`
 * account is publicly identifiable as such.
 */
export const TRUST_TIERS = ['restricted', 'new', 'trusted', 'high_trust', 'verified'] as const;

export type TrustTier = (typeof TRUST_TIERS)[number];

export const trustTierSchema = z.enum(TRUST_TIERS);

export {
  deriveTrustLevel,
  deriveTrustScore,
  TRUST_SCORE_POINTS_PER_PERCENT,
  TRUST_LEVEL_MIN_TOTALS,
  TRUST_LEVELS,
  type TrustLevel,
  trustLevelSchema,
  trustScoreSchema,
} from './trustLevel';

/** Kind of entity a transaction may target. */
export const ETHOS_TARGET_ENTITY_TYPES = [
  'post',
  'comment',
  'report',
  'purchase',
  'event',
  'check_in',
  'manual_review',
  'user',
  'other',
] as const;

export type EthosTargetEntityType = (typeof ETHOS_TARGET_ENTITY_TYPES)[number];

export const ethosTargetEntityTypeSchema = z.enum(ETHOS_TARGET_ENTITY_TYPES);

export const ETHOS_INFLUENCE_CONTEXTS = ['default', 'report', 'moderation', 'ranking'] as const;

export type EthosInfluenceContext = (typeof ETHOS_INFLUENCE_CONTEXTS)[number];

export const ethosInfluenceContextSchema = z.enum(ETHOS_INFLUENCE_CONTEXTS);

/* -------------------------------------------------------------------------- */
/*  Ledger entry                                                              */
/* -------------------------------------------------------------------------- */

/**
 * A single immutable entry in the ethos ledger.
 *
 * The ledger is append-only: transactions are NEVER deleted. A correction is a
 * compensating REVERSAL (the original is marked `reversed` and a new `active`
 * transaction with negated points and `reversedTransactionId` pointing at it is
 * appended), written only by policy-driven code — never by a person.
 */
export interface EthosTransaction {
  /** The transaction's id, as a string. */
  id: string;
  /** Subject of the ethos change — the user whose balance moves. */
  userId: string;
  /** Signed point delta. Positive awards, negative penalties/reversals. */
  points: number;
  /** The rule/action key that produced this transaction (e.g. `post_created`). */
  actionType: string;
  /** Category bucket the points fall into. */
  category: EthosCategory;
  /** Canonical source application that reported the action, if any. */
  applicationId?: string;
  /** The specific credential used by the source application, if any. */
  credentialId?: string;
  /** Opaque id of the originating action in the source system (idempotency key). */
  sourceActionId?: string;
  /** Source-system action type (e.g. `report_confirmed`, `event_check_in`). */
  sourceActionType?: string;
  /** Id of the entity the action targeted (post id, report id, etc.). */
  targetEntityId?: string;
  /** Kind of the targeted entity. */
  targetEntityType?: EthosTargetEntityType;
  /** Lifecycle status — only `active` transactions count toward the balance. */
  status: EthosTransactionStatus;
  /**
   * Set ONLY on a compensating reversal transaction; references the original
   * transaction it reverses. The original carries `status: 'reversed'`.
   */
  reversedTransactionId?: string;
  /** Human-readable reason / note. */
  reason?: string;
  /**
   * Free-form structured metadata from the source system.
   *
   * Names third parties (the attestor who physically met the subject, the
   * staking voucher, a resolved validation's juror roster), which is why the
   * ledger is readable by its subject alone.
   */
  metadata?: Record<string, unknown>;
  /** The user who caused this change (the liker, the reporting user). */
  createdByUserId?: string;
  /** The principal whose policy-driven action reversed this transaction. */
  reviewedByUserId?: string;
  /** ISO 8601 timestamp the transaction was reviewed at, if reviewed. */
  reviewedAt?: string;
  /** ISO 8601 creation timestamp. */
  createdAt: string;
  /** ISO 8601 last-update timestamp. */
  updatedAt: string;
}

export const ethosTransactionSchema: z.ZodType<EthosTransaction> = z.object({
  id: z.string(),
  userId: z.string(),
  points: z.number(),
  actionType: z.string(),
  category: ethosCategorySchema,
  applicationId: z.string().optional(),
  credentialId: z.string().optional(),
  sourceActionId: z.string().optional(),
  sourceActionType: z.string().optional(),
  targetEntityId: z.string().optional(),
  targetEntityType: ethosTargetEntityTypeSchema.optional(),
  status: ethosTransactionStatusSchema,
  reversedTransactionId: z.string().optional(),
  reason: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdByUserId: z.string().optional(),
  reviewedByUserId: z.string().optional(),
  reviewedAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/* -------------------------------------------------------------------------- */
/*  Balance — the two views                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Per-category sums of a user's ACTIVE transactions. `penalties` is the
 * absolute sum of every negative-point transaction across all categories; the
 * named buckets carry the signed sum of transactions in that category.
 */
export interface EthosBalanceBreakdown {
  content: number;
  social: number;
  trust: number;
  moderation: number;
  physical: number;
  penalties: number;
}

export const ethosBalanceBreakdownSchema: z.ZodType<EthosBalanceBreakdown> = z.object({
  content: z.number(),
  social: z.number(),
  trust: z.number(),
  moderation: z.number(),
  physical: z.number(),
  penalties: z.number(),
});

/**
 * Capped influence weights. Every weight is clamped to a configured range and
 * restricted users are floored on every axis, so no single account can dominate
 * ranking, moderation or reporting.
 */
export interface EthosInfluence {
  /** General-purpose trust weight derived from the lifetime total. */
  defaultWeight: number;
  /** Weight applied to this user's reports (scales with report accuracy). */
  reportWeight: number;
  /** Weight applied to this user's moderation actions (scales with tier). */
  moderationWeight: number;
  /** Damped weight applied to this user's ranking feedback. */
  rankingFeedbackWeight: number;
}

export const ethosInfluenceSchema: z.ZodType<EthosInfluence> = z.object({
  defaultWeight: z.number(),
  reportWeight: z.number(),
  moderationWeight: z.number(),
  rankingFeedbackWeight: z.number(),
});

/** Reliability signals derived from the user's moderation track record. */
export interface EthosReliability {
  /** Count of active transactions stamped `report_confirmed`. */
  accurateReports: number;
  /** Count of active transactions stamped `report_rejected`. */
  rejectedReports: number;
  /** accurate / (accurate + rejected), or the neutral 0.5 when no history. */
  reportAccuracyScore: number;
  /** Smoothed 0..1 abuse signal; high values force the `restricted` tier. */
  abuseScore: number;
}

export const ethosReliabilitySchema: z.ZodType<EthosReliability> = z.object({
  accurateReports: z.number(),
  rejectedReports: z.number(),
  reportAccuracyScore: z.number(),
  abuseScore: z.number(),
});

/** The fields both balance views share. Kept as a shape so the full view can spread it. */
const balanceSummaryShape = {
  userId: z.string(),
  total: z.number(),
  trustTier: trustTierSchema,
};

/**
 * The PUBLIC view of a user's ethos — everything a caller who is not the
 * subject receives from `GET /ethos/:userId/balance`.
 *
 * Deliberately limited to the two signals the already-public
 * `GET /ethos/leaderboard` publishes per user, so an untokened read of a
 * balance exposes no class of signal that is not public already.
 */
export interface EthosBalanceSummary {
  userId: string;
  /** Net lifetime total across all active transactions. */
  total: number;
  trustTier: TrustTier;
}

export const ethosBalanceSummarySchema: z.ZodType<EthosBalanceSummary> =
  z.object(balanceSummaryShape);

/**
 * The SUBJECT view of a user's ethos — the cached, recomputable snapshot in
 * full, served only to the subject themselves.
 *
 * Everything beyond {@link EthosBalanceSummary} is the platform's internal
 * judgement about the person and is withheld from third parties: `reliability`
 * (the abuse verdict), `influence` (what the account is worth to ranking,
 * reporting and moderation), the `positive` / `negative` / `breakdown`
 * decomposition (which exposes sanction history the total alone hides), and the
 * timestamps (a timing oracle for the subject's last ethos event).
 *
 * Reach this type by reading YOUR OWN balance (`oxy.ethos.balance()`), or
 * by narrowing a {@link EthosBalanceView} with {@link isFullEthosBalance}.
 */
export interface EthosBalance extends EthosBalanceSummary {
  /** Sum of positive points only. */
  positive: number;
  /** Sum of negative points only (a negative number). */
  negative: number;
  breakdown: EthosBalanceBreakdown;
  influence: EthosInfluence;
  reliability: EthosReliability;
  /** ISO 8601 timestamp the snapshot was last recomputed at. */
  recalculatedAt: string;
  /** ISO 8601 last-update timestamp. */
  updatedAt: string;

  // ---------------------------------------------------------------------
  // V2 — the multidimensional snapshot.
  //
  // OPTIONAL on the wire and additive by design: a client written against
  // the single-score model keeps working, and a balance document written
  // before the multidimensional recompute simply omits them. A current
  // server always sends all six. Each block is a SEPARATE AXIS — the whole
  // reason they exist is that a single `total` let contribution offset
  // conduct, and let one small penalty restrict a new account outright.
  // ---------------------------------------------------------------------

  /** Whether Oxy believes this is a real, distinct person. Confers nothing else. */
  personhood?: EthosPersonhood;
  /** What the person built. Excludes conduct penalties. */
  contribution?: EthosContribution;
  /**
   * The standing moderation outcomes move. Derived from ACTIVE RISK alone, so
   * earning contribution points cannot cancel an active strike.
   */
  conduct?: EthosConduct;
  /** Reporting accuracy, smoothed with a neutral prior plus a confidence. */
  reporting?: EthosReporting;
  /** Reviewer reliability, per category and language rather than global. */
  reviewing?: EthosReviewing;
  /** Contextual weights: report priority, jury selection, ranking. Never vote weight. */
  contextualInfluence?: EthosContextualInfluence;
}

export const ethosBalanceSchema: z.ZodType<EthosBalance> = z.object({
  ...balanceSummaryShape,
  positive: z.number(),
  negative: z.number(),
  breakdown: ethosBalanceBreakdownSchema,
  influence: ethosInfluenceSchema,
  reliability: ethosReliabilitySchema,
  recalculatedAt: z.string(),
  updatedAt: z.string(),
  personhood: ethosPersonhoodSchema.optional(),
  contribution: ethosContributionSchema.optional(),
  conduct: ethosConductSchema.optional(),
  reporting: ethosReportingSchema.optional(),
  reviewing: ethosReviewingSchema.optional(),
  contextualInfluence: ethosContextualInfluenceSchema.optional(),
});

/**
 * What `GET /ethos/:userId/balance` may return for an ARBITRARY subject:
 * the full {@link EthosBalance} when the caller is that subject,
 * the {@link EthosBalanceSummary} otherwise.
 *
 * The server decides at request time from the caller's token, so a client asking
 * for someone else's balance cannot know statically which view it will get —
 * hence the union. Reading anything past `userId` / `total` / `trustTier`
 * requires narrowing with {@link isFullEthosBalance}.
 */
export type EthosBalanceView = EthosBalance | EthosBalanceSummary;

/** Compile-time assertion helper: fails to instantiate unless `T` is `true`. */
type AssertTrue<T extends true> = T;

/**
 * THE INVARIANT THIS MODULE EXISTS TO HOLD, checked by the compiler.
 *
 * `keyof` a union is the keys COMMON to its members, so a private field is only
 * `keyof EthosBalanceView` if the PUBLIC view declares it too. Should
 * anyone widen {@link EthosBalanceSummary} — or collapse the union back to
 * a single shape — one of these arms becomes `false` and `tsc` fails, rather
 * than a consumer silently regaining `balance.reliability.x` on a stranger's
 * balance and crashing at runtime.
 *
 * This lives in the source, NOT in `__tests__`, so `tsc --noEmit` and
 * `build:types` both check it on every build.
 */
type _PrivateFieldsAreUnreachableOnTheView = AssertTrue<
  'reliability' extends keyof EthosBalanceView
    ? false
    : 'influence' extends keyof EthosBalanceView
      ? false
      : 'breakdown' extends keyof EthosBalanceView
        ? false
        : 'positive' extends keyof EthosBalanceView
          ? false
          : // The V2 blocks are the most sensitive of the lot: `conduct`
            // names a sanction and `reporting` names the abuse verdict.
            'conduct' extends keyof EthosBalanceView
            ? false
            : 'reporting' extends keyof EthosBalanceView
              ? false
              : 'reviewing' extends keyof EthosBalanceView
                ? false
                : true
>;

/**
 * The other half: the public trust signal must stay reachable with NO
 * narrowing, so the common "show a tier and a total" render never needs a guard.
 */
type _PublicFieldsStayReachableOnTheView = AssertTrue<
  'userId' extends keyof EthosBalanceView
    ? 'total' extends keyof EthosBalanceView
      ? 'trustTier' extends keyof EthosBalanceView
        ? true
        : false
      : false
    : false
>;

/* -------------------------------------------------------------------------- */
/*  Rule, leaderboard, influence                                              */
/* -------------------------------------------------------------------------- */

/**
 * An ethos award/penalty rule, keyed by `actionType`. Rules are defined in
 * Oxy's code and versioned; no endpoint edits them.
 */
export interface EthosRule {
  /** Unique action key (e.g. `post_created`). */
  actionType: string;
  /** Signed points the rule awards (may be negative for penalties). */
  points: number;
  /** Category the resulting transaction is filed under. */
  category: EthosCategory;
  description: string;
  /** Per (user, actionType) cooldown in minutes; 0 disables the cooldown. */
  cooldownInMinutes: number;
}

export const ethosRuleSchema: z.ZodType<EthosRule> = z.object({
  actionType: z.string(),
  points: z.number(),
  category: ethosCategorySchema,
  description: z.string(),
  cooldownInMinutes: z.number(),
});

/** `GET /ethos/rules` — the rules in code and their version. */
export interface EthosRulesResponse {
  version: number;
  rules: EthosRule[];
}

export const ethosRulesResponseSchema: z.ZodType<EthosRulesResponse> = z.object({
  version: z.number().check(integerCheck()),
  rules: z.array(ethosRuleSchema),
});

/**
 * The user a {@link EthosLeaderboardEntry} is about.
 *
 * A deliberately narrow projection, not a full user DTO: the leaderboard is
 * public, so it publishes only what is needed to render a row and route to the
 * profile. `name` comes from the same canonical composition every other user
 * DTO uses, so `name.displayName` is present exactly when the API resolved a
 * real name — fall back to the handle when it is absent, never recompose.
 */
export interface EthosLeaderboardUser {
  /** The user's id, as a string. */
  id: string;
  username: string;
  name: UserNameResponse;
  /** Avatar FILE ID (not a URL) — resolve it through the SDK's media chokepoint. */
  avatar?: string;
  /** secp256k1 public key; absent for accounts with no self-custody identity. */
  publicKey?: string;
}

export const ethosLeaderboardUserSchema: z.ZodType<EthosLeaderboardUser> = z.object({
  id: z.string(),
  username: z.string(),
  name: userNameSchema,
  avatar: z.string().optional(),
  publicKey: z.string().optional(),
});

/** A single leaderboard row: the user, their lifetime total, tier and rank. */
export interface EthosLeaderboardEntry {
  user: EthosLeaderboardUser;
  /** Net lifetime total. */
  total: number;
  /** Derived trust tier. */
  trustTier: TrustTier;
  /** 1-based rank within the leaderboard (`offset + index + 1`). */
  rank: number;
}

export const ethosLeaderboardEntrySchema: z.ZodType<EthosLeaderboardEntry> = z.object({
  user: ethosLeaderboardUserSchema,
  total: z.number(),
  trustTier: trustTierSchema,
  rank: z.number(),
});

/**
 * `GET /ethos/:userId/influence` — the requested context, the single capped
 * weight for that context, and the full influence block.
 */
export interface EthosInfluenceResult {
  context: EthosInfluenceContext;
  weight: number;
  influence: EthosInfluence;
}

export const ethosInfluenceResultSchema: z.ZodType<EthosInfluenceResult> = z.object({
  context: ethosInfluenceContextSchema,
  weight: z.number(),
  influence: ethosInfluenceSchema,
});

/* -------------------------------------------------------------------------- */
/*  Request bodies                                                            */
/* -------------------------------------------------------------------------- */

/**
 * `POST /ethos/award`.
 *
 * Only a source app awards: a service token carrying the privileged
 * `ethos:write` scope reports an action, priced by the rule in code. No
 * person — user or Oxy staff — may award. `applicationId` / `credentialId` are
 * resolved from the token; client-supplied values for those two are ignored.
 */
export interface AwardEthosInput {
  /** The subject whose ethos changes (`_id` or publicKey). */
  userId: string;
  /** The enabled rule's action key (e.g. `post_created`). */
  actionType: string;
  /** Source application id (ignored for service tokens). */
  applicationId?: string;
  /** Source credential id (ignored for service tokens). */
  credentialId?: string;
  /** Opaque originating-action id used as the idempotency key. */
  sourceActionId?: string;
  /** Source-system action type. */
  sourceActionType?: string;
  /** Id of the targeted entity. */
  targetEntityId?: string;
  /** Kind of the targeted entity. */
  targetEntityType?: EthosTargetEntityType;
  /** Optional human-readable reason (max 500 chars). */
  reason?: string;
  /** Free-form structured metadata from the source system. */
  metadata?: Record<string, unknown>;
}

export const awardEthosSchema: z.ZodType<AwardEthosInput> = z.object({
  userId: z.string().trim().check(utf16MinLength(1)),
  actionType: z.string().trim().check(utf16MinLength(1)),
  applicationId: z.string().trim().check(utf16MinLength(1)).optional(),
  credentialId: z.string().trim().check(utf16MinLength(1)).optional(),
  sourceActionId: z.string().trim().check(utf16MinLength(1)).optional(),
  sourceActionType: z.string().trim().check(utf16MinLength(1)).optional(),
  targetEntityId: z.string().trim().check(utf16MinLength(1)).optional(),
  targetEntityType: ethosTargetEntityTypeSchema.optional(),
  reason: z.string().trim().check(utf16MaxLength(500)).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

// =============================================================================
// STANDING — what Ethos currently allows a person (`GET /ethos/:userId/standing`)
// and the thresholds it is judged against (`GET /ethos/thresholds`).
// =============================================================================

/**
 * The extras a minimum Ethos is asked for. Posting is not one of them: it is
 * allowed at any Ethos of 0 or more.
 */
export const ETHOS_THRESHOLD_FEATURES = ['links', 'dmStrangers', 'createCommunity'] as const;

export type EthosThresholdFeature = (typeof ETHOS_THRESHOLD_FEATURES)[number];

/**
 * Where a signed balance sits: `negative` below 0; `new` from 0 (every account
 * starts here); `established` once above 0 and past the bar for the first extra;
 * `trusted` from 100. A description, never a gate: what a person may do is
 * `canPost` and `features`.
 */
export const ETHOS_STANDING_TIERS = ['negative', 'new', 'established', 'trusted'] as const;

export type EthosStandingTier = (typeof ETHOS_STANDING_TIERS)[number];

export const ethosThresholdFeatureSchema: z.ZodType<EthosThresholdFeature> =
  z.enum(ETHOS_THRESHOLD_FEATURES);

export const ethosStandingTierSchema: z.ZodType<EthosStandingTier> = z.enum(ETHOS_STANDING_TIERS);

/** A raised threshold announced and waiting out its notice. */
export interface EthosPendingThreshold {
  value: number;
  /** ISO 8601: from then on `value` is the threshold in force. */
  effectiveAt: string;
}

/** One feature's threshold in force and the raise waiting, if any. */
export interface EthosThreshold {
  current: number;
  pending: EthosPendingThreshold | null;
}

export type EthosThresholdsByFeature = Record<EthosThresholdFeature, EthosThreshold>;

const ethosThresholdSchema: z.ZodType<EthosThreshold> = z.object({
  current: z.number().check(integerCheck()),
  pending: z
    .object({ value: z.number().check(integerCheck()), effectiveAt: z.string() })
    .nullable(),
});

const ethosThresholdsByFeatureSchema: z.ZodType<EthosThresholdsByFeature> = z.object({
  links: ethosThresholdSchema,
  dmStrangers: ethosThresholdSchema,
  createCommunity: ethosThresholdSchema,
});

/**
 * One person's standing: the TRUE signed balance, and what it allows.
 *
 * `balance` may be negative: this is not the public balance, which hides that.
 * It is for services and for the person themselves, never for display to
 * others.
 *
 * With `scoringEnabled` false nothing is enforced: `canPost` is true and every
 * feature is true whatever the balance. `tier` is still computed, but it binds
 * nothing. A consumer that cannot reach this endpoint (unreachable, 404, any
 * error) treats the person as allowed: that fail-open is the deliberate inert
 * default.
 */
export interface EthosStanding {
  userId: string;
  scoringEnabled: boolean;
  balance: number;
  tier: EthosStandingTier;
  /** False only when scoring is on and the balance is below 0. */
  canPost: boolean;
  features: Record<EthosThresholdFeature, boolean>;
  thresholds: EthosThresholdsByFeature;
  /**
   * The appeal screen of the moderation decision that closed posting
   * (`https://mention.org/moderation/appeal/<statementId>`); null when no decision
   * is behind the restriction (nothing is restricted, or only a threshold is not met).
   */
  appealUrl: string | null;
}

export const ethosStandingSchema: z.ZodType<EthosStanding> = z.object({
  userId: z.string(),
  scoringEnabled: z.boolean(),
  balance: z.number().check(integerCheck()),
  tier: ethosStandingTierSchema,
  canPost: z.boolean(),
  features: z.object({
    links: z.boolean(),
    dmStrangers: z.boolean(),
    createCommunity: z.boolean(),
  }),
  thresholds: ethosThresholdsByFeatureSchema,
  appealUrl: z.string().nullable(),
});

/**
 * The published parameters of the threshold formula
 * (`docs/ethos/dynamic-thresholds.md`). Served so the terms and the product
 * cannot disagree.
 */
export interface EthosThresholdFormula {
  /** The percentile of the active distribution each feature asks for. */
  percentiles: Record<EthosThresholdFeature, number>;
  /** The lowest any threshold can be. */
  floor: number;
  /** The most each threshold can ask for. */
  caps: Record<EthosThresholdFeature, number>;
  /** The most a threshold moves in one daily run. */
  maxDailyStep: number;
  /** Days between announcing a raise and it taking effect. */
  noticeDays: number;
  /** An account is active when a session was used within this many days. */
  activeWindowDays: number;
  /** Below this many active accounts no threshold moves. */
  minActivePopulation: number;
}

/**
 * The thresholds in force and waiting, the formula parameters, and when they
 * were last measured. Public, no personal data.
 */
export interface EthosThresholds {
  /** The global switch. False: no threshold binds anything. */
  scoringEnabled: boolean;
  thresholds: EthosThresholdsByFeature;
  formula: EthosThresholdFormula;
  /** ISO 8601 of the last daily run; null before the first. */
  computedAt: string | null;
}

const featureRecord = <T extends z.ZodType>(value: T) =>
  z.object({ links: value, dmStrangers: value, createCommunity: value });

export const ethosThresholdsSchema: z.ZodType<EthosThresholds> = z.object({
  scoringEnabled: z.boolean(),
  thresholds: ethosThresholdsByFeatureSchema,
  formula: z.object({
    percentiles: featureRecord(z.number()),
    floor: z.number(),
    caps: featureRecord(z.number()),
    maxDailyStep: z.number(),
    noticeDays: z.number(),
    activeWindowDays: z.number(),
    minActivePopulation: z.number(),
  }),
  computedAt: z.string().nullable(),
});
