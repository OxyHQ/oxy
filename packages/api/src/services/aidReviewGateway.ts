/**
 * Oxy's calls to CrowdSource's aid reviews, each as Oxy's own workload acting
 * for the applicant (ADR 0066): no session, key or secret, and CrowdSource asks
 * Oxy live whether this service may act for that account.
 *
 * What goes is the whole of what a jury sees: the denial reason, the rules
 * applied and the activity the applicant included.
 */
import {
  type CrowdSource,
  CrowdSourceApiError,
  crowdSourceForOxyService,
} from '@crowdsource.you/core';
import {
  AID_CONSENT_VERSION,
  type AidReview as CrowdSourceAidReview,
} from '@crowdsource.you/contracts';
import type { AidCriterionFinding, AidJuryOutcome } from '@oxy.so/contracts';
import { OxyServer } from '@oxy.so/core/server';
import { createAwsWorkloadCredentialProvider } from '@oxy.so/core/server/aws';

const CROWDSOURCE_BASE_URL = 'https://api.crowdsource.oxy.so';
const CALL_TIMEOUT_MS = 10_000;

export interface AidReviewSubmission {
  externalReviewId: string;
  language: string;
  reason: string;
  rules: { id: string; text: string }[];
  activity: string[];
}

export interface RemoteAidReview {
  id: string;
  status: 'in_review' | 'decided';
  round: number;
  decision?: {
    round: number;
    outcome: AidJuryOutcome;
    panelSize: number;
    agreeingVotes: number;
    criteria: { ruleId: string; finding: AidCriterionFinding }[];
    decidedAt: string;
  };
  appealableUntil?: string;
}

export interface AidReviewGateway {
  open(applicantAccountId: string, submission: AidReviewSubmission): Promise<RemoteAidReview>;
  get(applicantAccountId: string, remoteReviewId: string): Promise<RemoteAidReview>;
  appeal(
    applicantAccountId: string,
    remoteReviewId: string,
    statement: string | undefined,
  ): Promise<RemoteAidReview>;
}

function toRemote(review: CrowdSourceAidReview): RemoteAidReview {
  return {
    id: review.aidReviewId,
    status: review.status,
    round: review.revision,
    ...(review.decision
      ? {
          decision: {
            round: review.decision.revision,
            outcome: review.decision.outcome,
            panelSize: review.decision.statement.panelSize,
            agreeingVotes: review.decision.statement.agreeingVotes,
            criteria: review.decision.statement.criteria.map(({ ruleId, finding }) => ({
              ruleId,
              finding,
            })),
            decidedAt: review.decision.publishedAt,
          },
        }
      : {}),
    ...(review.appealableUntil ? { appealableUntil: review.appealableUntil } : {}),
  };
}

let oxy: OxyServer | undefined;

/** A client belongs to one applicant: built for the call and disposed after it. */
async function asApplicant<T>(
  applicantAccountId: string,
  call: (client: CrowdSource, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  oxy ??= new OxyServer({
    baseURL: (process.env.OXY_API_URL ?? 'https://api.oxy.so').replace(/\/$/, ''),
    workloadCredentials: createAwsWorkloadCredentialProvider(),
  });
  const client = crowdSourceForOxyService({
    oxy,
    baseUrl: CROWDSOURCE_BASE_URL,
    actingFor: { accountId: applicantAccountId },
  });
  try {
    return await call(client, AbortSignal.timeout(CALL_TIMEOUT_MS));
  } finally {
    client.dispose();
  }
}

export const aidReviewGateway: AidReviewGateway = {
  open: (applicantAccountId, submission) =>
    asApplicant(applicantAccountId, async (client, signal) => {
      const consent = await client.aidReviews.consent({ signal });
      if (consent.consentVersion !== AID_CONSENT_VERSION) {
        throw new Error('CrowdSource holds a different aid consent version');
      }
      return toRemote(
        await client.aidReviews.open(
          {
            externalReviewId: submission.externalReviewId,
            consentId: consent.consentId,
            language: submission.language,
            denial: { reason: submission.reason },
            criteria: submission.rules.map((rule) => ({ ruleId: rule.id, text: rule.text })),
            activity: submission.activity.map((description, index) => ({
              activityId: `a${index + 1}`,
              description,
            })),
          },
          { signal },
        ),
      );
    }),
  get: (applicantAccountId, remoteReviewId) =>
    asApplicant(applicantAccountId, async (client, signal) =>
      toRemote(await client.aidReviews.get(remoteReviewId, { signal })),
    ),
  appeal: (applicantAccountId, remoteReviewId, statement) =>
    asApplicant(applicantAccountId, async (client, signal) =>
      toRemote(
        await client.aidReviews.appeal(remoteReviewId, statement ? { statement } : {}, { signal }),
      ),
    ),
};

/** Why a call failed, in terms safe to log: never a text or an account id. */
export function describeGatewayFailure(error: unknown): { status: number | null } {
  return { status: error instanceof CrowdSourceApiError ? error.status : null };
}
