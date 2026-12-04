import { z } from 'zod';

export const aidDecisionParams = z.object({ decisionId: z.string().min(1).max(128) });

export const staffAidDecisionsQuery = z.object({
  applicantAccountId: z.string().min(1).max(128),
});
