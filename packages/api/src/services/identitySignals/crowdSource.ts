/**
 * Oxy's call to CrowdSource's identity-signal route, as Oxy's own workload (the
 * transport the Clarity and Peable clients use), so there is no key or secret
 * to configure. CrowdSource accepts it only from the application its settings
 * name as `identitySourceApplicationId`.
 */

import {
  type CrowdSource,
  CrowdSourceApiError,
  crowdSourceForOxyService,
} from '@crowdsource.you/core';
import { OxyServer } from '@oxy.so/core/server';
import { createAwsWorkloadCredentialProvider } from '@oxy.so/core/server/aws';
import type { IdentitySignal } from './derive';

const CROWDSOURCE_BASE_URL = 'https://api.crowdsource.oxy.so';
const SEND_TIMEOUT_MS = 10_000;

export type SendIdentitySignal = (userId: string, signal: IdentitySignal) => Promise<void>;

let client: CrowdSource | undefined;

export const sendIdentitySignal: SendIdentitySignal = async (userId, signal) => {
  client ??= crowdSourceForOxyService({
    oxy: new OxyServer({
      baseURL: (process.env.OXY_API_URL ?? 'https://api.oxy.so').replace(/\/$/, ''),
      workloadCredentials: createAwsWorkloadCredentialProvider(),
    }),
    baseUrl: CROWDSOURCE_BASE_URL,
  });
  await client.reputation.reportIdentitySignals(userId, signal, {
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
};

/**
 * Why a send failed, in terms that are safe to log: CrowdSource's messages name
 * the route, which carries the account id.
 */
export function describeSendFailure(error: unknown): {
  status: number | null;
  refusedForRegion: boolean;
} {
  return error instanceof CrowdSourceApiError
    ? { status: error.status, refusedForRegion: error.isRegionNotEligible }
    : { status: null, refusedForRegion: false };
}
