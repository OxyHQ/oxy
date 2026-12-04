/**
 * Aid decisions (oxy ADR 0071): what an Oxy aid program decided about a
 * person, by which written rules, and why.
 *
 * A record says nothing about the person's reputation, civic standing or
 * vouches, and has no field that could. Those never decide who receives aid
 * (EU AI Act art. 5; GDPR art. 22). A denial is always signed by an Oxy staff
 * person.
 */

import { z } from 'zod';
import { utf16MaxLength, utf16MinLength } from './stringChecks';

export const AID_OUTCOMES = ['granted', 'denied'] as const;
export type AidOutcome = (typeof AID_OUTCOMES)[number];

export const AID_RULES_MAX = 20;
export const AID_RULE_TEXT_MAX_LENGTH = 500;
export const AID_REASON_MAX_LENGTH = 2000;

const text = (maximum: number) =>
  z.string().check(utf16MinLength(1)).check(utf16MaxLength(maximum));

/** A criterion's own key: a token, never prose. */
export const AID_RULE_ID_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

/** The BCP 47 language of a decision's texts, such as `es` or `es-ES`. */
export const AID_LANGUAGE_PATTERN = /^[a-z]{2,3}(-[A-Z]{2})?$/;

/** One need criterion the decision applied, as it read at the time. */
export const aidRuleSchema = z
  .object({ id: z.string().regex(AID_RULE_ID_PATTERN), text: text(AID_RULE_TEXT_MAX_LENGTH) })
  .strict();
export type AidRule = z.infer<typeof aidRuleSchema>;

export const aidProgramSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/),
  name: text(120),
});
export type AidProgram = z.infer<typeof aidProgramSchema>;

/** `POST /aid/staff/decisions`. The signer is the staff session; never a field. */
export const recordAidDecisionSchema = z
  .object({
    program: aidProgramSchema.strict(),
    applicantAccountId: text(128),
    outcome: z.enum(AID_OUTCOMES),
    criteriaVersion: text(32),
    rules: z
      .array(aidRuleSchema)
      .min(1)
      .max(AID_RULES_MAX)
      .refine((rules) => new Set(rules.map((rule) => rule.id)).size === rules.length, {
        message: 'Rule ids must be unique.',
      }),
    /** The language the reason and the rules are written in. */
    language: z.string().regex(AID_LANGUAGE_PATTERN),
    /** Plain language, addressed to the applicant. A review jury reads it too, so it names nobody. */
    reason: text(AID_REASON_MAX_LENGTH),
    /** The earlier decision about this person that this one replaces. */
    supersedesDecisionId: text(128).optional(),
  })
  .strict();
export type RecordAidDecisionInput = z.infer<typeof recordAidDecisionSchema>;

/** A decision as its applicant reads it. */
export const aidDecisionSchema = z.object({
  id: z.string(),
  program: aidProgramSchema,
  outcome: z.enum(AID_OUTCOMES),
  criteriaVersion: z.string(),
  rules: z.array(z.object({ id: z.string(), text: z.string() })),
  reason: z.string(),
  language: z.string(),
  signedByStaff: z.boolean(),
  decidedAt: z.string(),
  supersedesDecisionId: z.string().nullable(),
  supersededByDecisionId: z.string().nullable(),
});
export type AidDecision = z.infer<typeof aidDecisionSchema>;

export const aidDecisionListSchema = z.object({ decisions: z.array(aidDecisionSchema) });
export type AidDecisionList = z.infer<typeof aidDecisionListSchema>;

/** A decision as Oxy staff read it: whose it is and who signed it. */
export const staffAidDecisionSchema = aidDecisionSchema.extend({
  applicantAccountId: z.string(),
  signedByAccountId: z.string().nullable(),
});
export type StaffAidDecision = z.infer<typeof staffAidDecisionSchema>;

export const staffAidDecisionListSchema = z.object({
  decisions: z.array(staffAidDecisionSchema),
});
export type StaffAidDecisionList = z.infer<typeof staffAidDecisionListSchema>;
