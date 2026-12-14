/**
 * Whether Ethos scoring binds anything, read from where the switch is: CrowdSource.
 *
 * CrowdSource's `ethos_settings` is the ONE record of whether Ethos is on
 * (`GET /v1/ethos/status`, `client.ethos.status()`); Oxy keeps no copy, so the
 * two cannot drift. Oxy only asks, never writes.
 *
 * ## Fail closed
 *
 * Anything but a clear "active" is OFF: a timeout, a network error, a 403, a 404,
 * a body that does not parse. With scoring off every gate Oxy serves answers
 * "allowed" and the daily job moves nothing, so an unreadable CrowdSource leaves
 * the system inert, never restrictive.
 *
 * ## Cached
 *
 * The answer is remembered for a minute (a failure for ten seconds, so a
 * CrowdSource outage is not hammered), and concurrent askers share one request.
 *
 * ## Per person
 *
 * While the EU/EEA is closed on CrowdSource's side, only a person KNOWN to live
 * outside the EEA is scored at all (everybody else, including everybody Oxy has
 * said nothing about, counts as inside). {@link isEthosScoringEnabledFor} applies
 * the same rule with Oxy's own residency derivation, the very one it sends to
 * CrowdSource as identity signals.
 */

import {
  ETHOS_STATUS_CACHE_MS,
  ETHOS_STATUS_FAILURE_CACHE_MS,
  ETHOS_STATUS_TIMEOUT_MS,
} from '../utils/ethosThresholds.constants';
import { logger } from '../utils/logger';
import { readCrowdSourceEthosStatus } from './identitySignals/crowdSource';
import { deriveIdentitySignals } from './identitySignals/derive';

/** What Oxy needs of CrowdSource's status. */
export interface EthosScoringStatus {
  /** Scoring is shown: CrowdSource's `active` and its ledger answering. */
  active: boolean;
  /** The EU/EEA is open (its switch and both legal gates). */
  euEeaEnabled: boolean;
}

const OFF: EthosScoringStatus = { active: false, euEeaEnabled: false };

let cached: { status: EthosScoringStatus; until: number } | undefined;
let inFlight: Promise<EthosScoringStatus> | undefined;

/** Forget what was remembered. For tests. */
export function resetEthosScoringCache(): void {
  cached = undefined;
  inFlight = undefined;
}

async function fetchStatus(now: () => number): Promise<EthosScoringStatus> {
  try {
    const status = await readCrowdSourceEthosStatus(ETHOS_STATUS_TIMEOUT_MS);
    const read: EthosScoringStatus = {
      active: status.active === true,
      euEeaEnabled: status.euEeaEnabled === true,
    };
    cached = { status: read, until: now() + ETHOS_STATUS_CACHE_MS };
    return read;
  } catch (error) {
    logger.warn('Ethos status unreadable from CrowdSource: scoring is treated as off', {
      error: error instanceof Error ? error.name : 'unknown',
    });
    cached = { status: OFF, until: now() + ETHOS_STATUS_FAILURE_CACHE_MS };
    return OFF;
  }
}

/** CrowdSource's activation state, or everything off when it cannot be read. */
export async function readEthosScoringStatus(
  now: () => number = Date.now,
): Promise<EthosScoringStatus> {
  if (cached && cached.until > now()) return cached.status;
  inFlight ??= fetchStatus(now).finally(() => {
    inFlight = undefined;
  });
  return inFlight;
}

/**
 * Whether Ethos scoring is on at all. The question the daily job, the
 * thresholds read and every global gate ask.
 */
export async function isEthosScoringEnabled(): Promise<boolean> {
  return (await readEthosScoringStatus()).active;
}

/**
 * Whether Ethos scoring applies to THIS person: scoring is on, and the person is
 * one CrowdSource processes: the EU/EEA is open, or Oxy knows they live outside it.
 * Anything unreadable is off.
 */
export async function isEthosScoringEnabledFor(userId: string): Promise<boolean> {
  const status = await readEthosScoringStatus();
  if (!status.active) return false;
  if (status.euEeaEnabled) return true;
  try {
    return (await deriveIdentitySignals(userId)).outside !== null;
  } catch (error) {
    logger.warn('Ethos residency unreadable: scoring is treated as off for this person', {
      error: error instanceof Error ? error.name : 'unknown',
    });
    return false;
  }
}
