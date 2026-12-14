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

/** Oxy's own CrowdSource client, built once. */
function crowdSourceClient(): CrowdSource {
  client ??= crowdSourceForOxyService({
    oxy: new OxyServer({
      baseURL: (process.env.OXY_API_URL ?? 'https://api.oxy.so').replace(/\/$/, ''),
      workloadCredentials: createAwsWorkloadCredentialProvider(),
    }),
    baseUrl: CROWDSOURCE_BASE_URL,
  });
  return client;
}

/**
 * Whether CrowdSource has Ethos switched on (`GET /v1/ethos/status`): the one
 * place a service asks, so nobody keeps a copy of the switch. Any credential
 * may ask; nothing about a person is in the answer. Throws on any failure; the
 * caller (`ethosScoring.service.ts`) reads a failure as "off".
 */
export async function readCrowdSourceEthosStatus(
  timeoutMs: number,
): Promise<{ active: boolean; euEeaEnabled: boolean }> {
  const status = await crowdSourceClient().ethos.status({ signal: AbortSignal.timeout(timeoutMs) });
  return { active: status.active, euEeaEnabled: status.euEeaEnabled };
}

export const sendIdentitySignal: SendIdentitySignal = async (userId, signal) => {
  await crowdSourceClient().ethos.reportIdentitySignals(userId, signal, {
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
