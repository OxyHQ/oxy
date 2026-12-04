/**
 * Applicant-requested review of an aid denial (oxy ADR 0072): a blind jury of
 * five looks again at the denial. The jury is shown the denial reason, the
 * rules applied and the activity the applicant chose to include, and nothing
 * else. Its outcome never grants or denies by itself: an overturned denial
 * goes back to an Oxy staff person.
 */

import { z } from 'zod';
import { utf16MaxLength, utf16MinLength } from './stringChecks';

/** The consent text the applicant accepts. A changed text is a new version. */
export const AID_REVIEW_CONSENT_VERSION = '1';

export const AID_ACTIVITY_MAX = 10;
export const AID_ACTIVITY_TEXT_MAX_LENGTH = 1000;
export const AID_APPEAL_TEXT_MAX_LENGTH = 2000;
/** How long after the final decision the case data is deleted. */
export const AID_CASE_DATA_RETENTION_DAYS = 30;

/** `sending`: consented, not yet received by the jury service. */
export const AID_REVIEW_STATUSES = ['sending', 'in_review', 'decided'] as const;
export type AidReviewStatus = (typeof AID_REVIEW_STATUSES)[number];

/** `inconclusive` is its own answer: the denial was neither upheld nor overturned. */
export const AID_JURY_OUTCOMES = [
  'denial_upheld',
  'denial_overturned',
  'insufficient_information',
  'inconclusive',
] as const;
export type AidJuryOutcome = (typeof AID_JURY_OUTCOMES)[number];

export const AID_CRITERION_FINDINGS = ['met', 'not_met', 'unclear'] as const;
export type AidCriterionFinding = (typeof AID_CRITERION_FINDINGS)[number];

const text = (maximum: number) =>
  z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(maximum));

/** `POST /aid/decisions/:decisionId/review`: the applicant's consent and what they include. */
export const requestAidReviewSchema = z
  .object({
    consentVersion: z.literal(AID_REVIEW_CONSENT_VERSION),
    accepted: z.literal(true),
    activity: z.array(text(AID_ACTIVITY_TEXT_MAX_LENGTH)).max(AID_ACTIVITY_MAX),
  })
  .strict();
export type RequestAidReviewInput = z.infer<typeof requestAidReviewSchema>;

/** `POST /aid/decisions/:decisionId/review/appeal`: to a new jury, once. */
export const appealAidReviewSchema = z
  .object({ statement: text(AID_APPEAL_TEXT_MAX_LENGTH).optional() })
  .strict();
export type AppealAidReviewInput = z.infer<typeof appealAidReviewSchema>;

/** One jury's decision and its statement of reasons. */
export const aidJuryDecisionSchema = z.object({
  round: z.number().int(),
  outcome: z.enum(AID_JURY_OUTCOMES),
  panelSize: z.number().int(),
  agreeingVotes: z.number().int(),
  /** What the jurors found for each rule. Empty once the case data is deleted. */
  criteria: z.array(z.object({ ruleId: z.string(), finding: z.enum(AID_CRITERION_FINDINGS) })),
  decidedAt: z.string(),
});
export type AidJuryDecision = z.infer<typeof aidJuryDecisionSchema>;

export const aidReviewSchema = z.object({
  id: z.string(),
  decisionId: z.string(),
  status: z.enum(AID_REVIEW_STATUSES),
  /** 1 for the first jury, 2 for the appeal jury. */
  round: z.number().int(),
  requestedAt: z.string(),
  /** What the applicant included; null once the case data is deleted. */
  activity: z.array(z.string()).nullable(),
  jury: z.array(aidJuryDecisionSchema),
  /** Until when the latest decision may be appealed; null when it may not. */
  appealableUntil: z.string().nullable(),
  dataDeletedAt: z.string().nullable(),
});
export type AidReview = z.infer<typeof aidReviewSchema>;

export const ownAidReviewSchema = z.object({ review: aidReviewSchema.nullable() });
export type OwnAidReview = z.infer<typeof ownAidReviewSchema>;

/** Overturned denials a staff person has still to act on. */
export const staffAidReviewListSchema = z.object({
  reviews: z.array(aidReviewSchema.extend({ applicantAccountId: z.string() })),
});
export type StaffAidReviewList = z.infer<typeof staffAidReviewListSchema>;
