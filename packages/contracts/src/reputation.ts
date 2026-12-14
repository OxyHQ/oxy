/**
 * @deprecated The feature is called **Ethos**. Every name in this module is an
 * alias of its Ethos successor in `./ethos` / `./moderationEthos` — the same
 * object, not a copy — kept so a consumer written against the Reputation names
 * keeps compiling. New code imports the Ethos names; this module goes away in a
 * future major.
 */
import {
  ETHOS_CATEGORIES,
  ETHOS_TRANSACTION_STATUSES,
  ETHOS_TARGET_ENTITY_TYPES,
  ETHOS_INFLUENCE_CONTEXTS,
  ethosCategorySchema,
  ethosTransactionStatusSchema,
  ethosTargetEntityTypeSchema,
  ethosInfluenceContextSchema,
  ethosTransactionSchema,
  ethosBalanceBreakdownSchema,
  ethosInfluenceSchema,
  ethosReliabilitySchema,
  ethosBalanceSummarySchema,
  ethosBalanceSchema,
  ethosRuleSchema,
  ethosRulesResponseSchema,
  ethosLeaderboardUserSchema,
  ethosLeaderboardEntrySchema,
  ethosInfluenceResultSchema,
  awardEthosSchema,
  isFullEthosBalance,
  type EthosCategory,
  type EthosTransactionStatus,
  type EthosTargetEntityType,
  type EthosInfluenceContext,
  type EthosTransaction,
  type EthosBalanceBreakdown,
  type EthosInfluence,
  type EthosReliability,
  type EthosBalanceSummary,
  type EthosBalance,
  type EthosBalanceView,
  type EthosRule,
  type EthosRulesResponse,
  type EthosLeaderboardUser,
  type EthosLeaderboardEntry,
  type EthosInfluenceResult,
  type AwardEthosInput,
} from './ethos';
import {
  ethosPersonhoodSchema,
  ethosContributionSchema,
  ethosConductSchema,
  ethosReportingSchema,
  ethosReviewingSchema,
  ethosContextualInfluenceSchema,
  type EthosPersonhood,
  type EthosContribution,
  type EthosConduct,
  type EthosReporting,
  type EthosReviewing,
  type EthosContextualInfluence,
} from './moderationEthos';

/** @deprecated Use `ETHOS_CATEGORIES`. */
export const REPUTATION_CATEGORIES = ETHOS_CATEGORIES;
/** @deprecated Use `ETHOS_TRANSACTION_STATUSES`. */
export const REPUTATION_TRANSACTION_STATUSES = ETHOS_TRANSACTION_STATUSES;
/** @deprecated Use `ETHOS_TARGET_ENTITY_TYPES`. */
export const REPUTATION_TARGET_ENTITY_TYPES = ETHOS_TARGET_ENTITY_TYPES;
/** @deprecated Use `ETHOS_INFLUENCE_CONTEXTS`. */
export const REPUTATION_INFLUENCE_CONTEXTS = ETHOS_INFLUENCE_CONTEXTS;
/** @deprecated Use `ethosCategorySchema`. */
export const reputationCategorySchema = ethosCategorySchema;
/** @deprecated Use `ethosTransactionStatusSchema`. */
export const reputationTransactionStatusSchema = ethosTransactionStatusSchema;
/** @deprecated Use `ethosTargetEntityTypeSchema`. */
export const reputationTargetEntityTypeSchema = ethosTargetEntityTypeSchema;
/** @deprecated Use `ethosInfluenceContextSchema`. */
export const reputationInfluenceContextSchema = ethosInfluenceContextSchema;
/** @deprecated Use `ethosTransactionSchema`. */
export const reputationTransactionSchema = ethosTransactionSchema;
/** @deprecated Use `ethosBalanceBreakdownSchema`. */
export const reputationBalanceBreakdownSchema = ethosBalanceBreakdownSchema;
/** @deprecated Use `ethosInfluenceSchema`. */
export const reputationInfluenceSchema = ethosInfluenceSchema;
/** @deprecated Use `ethosReliabilitySchema`. */
export const reputationReliabilitySchema = ethosReliabilitySchema;
/** @deprecated Use `ethosBalanceSummarySchema`. */
export const reputationBalanceSummarySchema = ethosBalanceSummarySchema;
/** @deprecated Use `ethosBalanceSchema`. */
export const reputationBalanceSchema = ethosBalanceSchema;
/** @deprecated Use `ethosRuleSchema`. */
export const reputationRuleSchema = ethosRuleSchema;
/** @deprecated Use `ethosRulesResponseSchema`. */
export const reputationRulesResponseSchema = ethosRulesResponseSchema;
/** @deprecated Use `ethosLeaderboardUserSchema`. */
export const reputationLeaderboardUserSchema = ethosLeaderboardUserSchema;
/** @deprecated Use `ethosLeaderboardEntrySchema`. */
export const reputationLeaderboardEntrySchema = ethosLeaderboardEntrySchema;
/** @deprecated Use `ethosInfluenceResultSchema`. */
export const reputationInfluenceResultSchema = ethosInfluenceResultSchema;
/** @deprecated Use `awardEthosSchema`. */
export const awardReputationSchema = awardEthosSchema;
/** @deprecated Use `isFullEthosBalance`. */
export const isFullReputationBalance = isFullEthosBalance;
/** @deprecated Use `ethosPersonhoodSchema`. */
export const reputationPersonhoodSchema = ethosPersonhoodSchema;
/** @deprecated Use `ethosContributionSchema`. */
export const reputationContributionSchema = ethosContributionSchema;
/** @deprecated Use `ethosConductSchema`. */
export const reputationConductSchema = ethosConductSchema;
/** @deprecated Use `ethosReportingSchema`. */
export const reputationReportingSchema = ethosReportingSchema;
/** @deprecated Use `ethosReviewingSchema`. */
export const reputationReviewingSchema = ethosReviewingSchema;
/** @deprecated Use `ethosContextualInfluenceSchema`. */
export const reputationContextualInfluenceSchema = ethosContextualInfluenceSchema;

/** @deprecated Use `EthosCategory`. */
export type ReputationCategory = EthosCategory;
/** @deprecated Use `EthosTransactionStatus`. */
export type ReputationTransactionStatus = EthosTransactionStatus;
/** @deprecated Use `EthosTargetEntityType`. */
export type ReputationTargetEntityType = EthosTargetEntityType;
/** @deprecated Use `EthosInfluenceContext`. */
export type ReputationInfluenceContext = EthosInfluenceContext;
/** @deprecated Use `EthosTransaction`. */
export type ReputationTransaction = EthosTransaction;
/** @deprecated Use `EthosBalanceBreakdown`. */
export type ReputationBalanceBreakdown = EthosBalanceBreakdown;
/** @deprecated Use `EthosInfluence`. */
export type ReputationInfluence = EthosInfluence;
/** @deprecated Use `EthosReliability`. */
export type ReputationReliability = EthosReliability;
/** @deprecated Use `EthosBalanceSummary`. */
export type ReputationBalanceSummary = EthosBalanceSummary;
/** @deprecated Use `EthosBalance`. */
export type ReputationBalance = EthosBalance;
/** @deprecated Use `EthosBalanceView`. */
export type ReputationBalanceView = EthosBalanceView;
/** @deprecated Use `EthosRule`. */
export type ReputationRule = EthosRule;
/** @deprecated Use `EthosRulesResponse`. */
export type ReputationRulesResponse = EthosRulesResponse;
/** @deprecated Use `EthosLeaderboardUser`. */
export type ReputationLeaderboardUser = EthosLeaderboardUser;
/** @deprecated Use `EthosLeaderboardEntry`. */
export type ReputationLeaderboardEntry = EthosLeaderboardEntry;
/** @deprecated Use `EthosInfluenceResult`. */
export type ReputationInfluenceResult = EthosInfluenceResult;
/** @deprecated Use `AwardEthosInput`. */
export type AwardReputationInput = AwardEthosInput;
/** @deprecated Use `EthosPersonhood`. */
export type ReputationPersonhood = EthosPersonhood;
/** @deprecated Use `EthosContribution`. */
export type ReputationContribution = EthosContribution;
/** @deprecated Use `EthosConduct`. */
export type ReputationConduct = EthosConduct;
/** @deprecated Use `EthosReporting`. */
export type ReputationReporting = EthosReporting;
/** @deprecated Use `EthosReviewing`. */
export type ReputationReviewing = EthosReviewing;
/** @deprecated Use `EthosContextualInfluence`. */
export type ReputationContextualInfluence = EthosContextualInfluence;
