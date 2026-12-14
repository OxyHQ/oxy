/**
 * Oxy's calls to CrowdSource for the disputes Oxy itself owns (a copyright counter-notice, the
 * appeal of an account limitation): `POST /v1/reports` to open a case and `GET /v1/cases/{id}` to
 * read it, as Oxy's own workload (`crowdSourceForOxyService`, no session, key or secret).
 *
 * CrowdSource has no "dispute" case kind: a case is a report about a SUBJECT. A dispute is
 * expressed as the custom subject `custom.oxy.<what>` with the allegation `other.policy_specific`,
 * and the text a jury reads carries both sides' words and NOTHING that names a person. Reading
 * the verdict is polling (`GET /v1/cases/{id}`), so there is no webhook endpoint or secret to
 * register. Another worker changes how a jury is drawn and weighted; none of that is visible here.
 */

import { CrowdSourceApiError, crowdSourceForOxyService } from '@crowdsource.you/core';
import { OxyServer } from '@oxy.so/core/server';
import { createAwsWorkloadCredentialProvider } from '@oxy.so/core/server/aws';
import type { ModerationJuryOutcome } from '../../db/schema';

const CROWDSOURCE_BASE_URL = 'https://api.crowdsource.oxy.so';
const CALL_TIMEOUT_MS = 10_000;
/** Below CrowdSource's own text limit for one resource. */
export const DISPUTE_TEXT_MAX = 8000;

/** The dispute as a jury reads it: no names, no addresses, no account ids. */
export interface DisputeSubmission {
  /** Oxy's own case id: the idempotency key on the jury side. */
  externalId: string;
  subjectType: 'custom.oxy.copyright_dispute' | 'custom.oxy.account_limitation';
  text: string;
  question: string;
}

export interface RemoteDispute {
  id: string;
  status: 'in_review' | 'decided';
  outcome?: ModerationJuryOutcome;
}

export interface DisputeGateway {
  open(submission: DisputeSubmission): Promise<RemoteDispute>;
  get(remoteCaseId: string): Promise<RemoteDispute>;
}

let oxy: OxyServer | undefined;

async function withClient<T>(
  call: (client: ReturnType<typeof crowdSourceForOxyService>, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  oxy ??= new OxyServer({
    baseURL: (process.env.OXY_API_URL ?? 'https://api.oxy.so').replace(/\/$/, ''),
    workloadCredentials: createAwsWorkloadCredentialProvider(),
  });
  const client = crowdSourceForOxyService({ oxy, baseUrl: CROWDSOURCE_BASE_URL });
  try {
    return await call(client, AbortSignal.timeout(CALL_TIMEOUT_MS));
  } finally {
    client.dispose();
  }
}

/** What a case view says: a decision with an outcome is a verdict; anything else is still open. */
export function readCase(view: unknown, id: string): RemoteDispute {
  const decision = (view as { decision?: { outcome?: string; status?: string } | null } | null)
    ?.decision;
  if (!decision || typeof decision.outcome !== 'string') return { id, status: 'in_review' };
  if (decision.status !== undefined && decision.status !== 'final')
    return { id, status: 'in_review' };
  const outcome: ModerationJuryOutcome =
    decision.outcome === 'violation'
      ? 'violation'
      : decision.outcome === 'no_violation'
        ? 'no_violation'
        : 'inconclusive';
  return { id, status: 'decided', outcome };
}

export const crowdSourceDisputeGateway: DisputeGateway = {
  open: (submission) =>
    withClient(async (client, signal) => {
      const receipt = await client.reports.create(
        {
          externalReportId: submission.externalId,
          subject: { externalId: submission.externalId, type: submission.subjectType },
          content: { type: 'text', data: { text: submission.text, formatting: 'plain' } },
          allegations: [{ code: 'other.policy_specific', details: submission.question }],
          privacy: { retentionDays: 30, allowCommunityReview: true, containsPersonalData: false },
        },
        { signal },
      );
      return { id: receipt.caseId, status: 'in_review' as const };
    }),
  get: (remoteCaseId) =>
    withClient(async (client, signal) =>
      readCase(await client.cases.get(remoteCaseId, { signal }), remoteCaseId),
    ),
};

/** Why a call failed, in terms safe to log: never a text or an id. */
export function describeDisputeFailure(error: unknown): { status: number | null } {
  return { status: error instanceof CrowdSourceApiError ? error.status : null };
}
