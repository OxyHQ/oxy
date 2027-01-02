/**
 * The ECB's USD/EUR reference rate, read by the server and served to the apps.
 *
 * Browsers used to ask `data-api.ecb.europa.eu` themselves. That request is cross-origin, its first
 * (cold) answer takes more than the few seconds a page gives it, and a reload aborts it
 * (`net::ERR_ABORTED`), so euro prices read "Equivalent in EUR unavailable". The server asks once an
 * hour, keeps the answer, and every app reads it from Oxy's own origin.
 *
 * The ECB publishes one rate per working day and none on weekends or holidays, so the reference is
 * good for four days from the day it was fixed (the window `@peable.to/sdk/display` applies too). A
 * failed or slow refresh keeps serving the last observation inside that window; past it there is no
 * reference and the price is unavailable, never a guess.
 */
import { logger } from '../utils/logger';

const ECB_URL =
  'https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?lastNObservations=1&format=csvdata';
const MAX_AGE_MS = 4 * 24 * 60 * 60 * 1000;
const REFRESH_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;

export interface UsdEurReference {
  /** USD per one EUR, as the ECB prints it. */
  usdPerEur: string;
  source: string;
  /** The day the ECB fixed it, midnight UTC. */
  observedAt: string;
  /** `observedAt` + four days. */
  expiresAt: string;
}

/** The one observation in the ECB's CSV, or `null` when it is not exactly the series asked for. */
export function parseEcbUsdEur(csv: string): UsdEurReference | null {
  const rows = csv
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => line.split(','));
  const [header, row] = rows;
  if (
    rows.length !== 2 ||
    !header ||
    !row ||
    header[0] !== 'KEY' ||
    header[6] !== 'TIME_PERIOD' ||
    header[7] !== 'OBS_VALUE' ||
    header[8] !== 'OBS_STATUS' ||
    row[0] !== 'EXR.D.USD.EUR.SP00.A' ||
    row[2] !== 'USD' ||
    row[3] !== 'EUR' ||
    row[8] !== 'A'
  )
    return null;
  const day = row[6] ?? '';
  const value = row[7] ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value))
    return null;
  const observed = Date.parse(`${day}T00:00:00.000Z`);
  const rate = Number(value);
  if (!Number.isFinite(observed) || new Date(observed).toISOString().slice(0, 10) !== day)
    return null;
  // A figure outside a sane band is a broken feed, not a rate.
  if (!(rate > 0.1 && rate < 10)) return null;
  return {
    usdPerEur: value,
    source: ECB_URL,
    observedAt: new Date(observed).toISOString(),
    expiresAt: new Date(observed + MAX_AGE_MS).toISOString(),
  };
}

const fresh = (reference: UsdEurReference, now: number): boolean =>
  Date.parse(reference.observedAt) <= now + 1000 && Date.parse(reference.expiresAt) > now;

let cached: { reference: UsdEurReference; fetchedAt: number } | null = null;
let inflight: Promise<void> | null = null;

async function refresh(fetcher: typeof fetch, now: number): Promise<void> {
  try {
    const response = await fetcher(ECB_URL, {
      headers: { Accept: 'text/csv' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`ECB answered ${response.status}`);
    const reference = parseEcbUsdEur(await response.text());
    if (!reference) throw new Error('ECB answer is not the USD/EUR reference');
    cached = { reference, fetchedAt: now };
  } catch (error) {
    // Keep serving the last observation while it is inside the window.
    logger.warn('ECB USD/EUR reference refresh failed', {
      error: error instanceof Error ? error.message : String(error),
      lastObservation: cached?.reference.observedAt,
    });
  }
}

/** The reference a price in euros converts with, or `null` when none is fresh. */
export async function readUsdEurReference(
  now = Date.now(),
  fetcher: typeof fetch = fetch,
): Promise<UsdEurReference | null> {
  if (!cached || now - cached.fetchedAt >= REFRESH_MS) {
    inflight ??= refresh(fetcher, now).finally(() => {
      inflight = null;
    });
    // A task with nothing yet waits for the first answer; one with a reference does not.
    if (!cached || !fresh(cached.reference, now)) await inflight;
  }
  return cached && fresh(cached.reference, now) ? cached.reference : null;
}

/** For tests: forget the last answer. */
export function resetUsdEurReferenceForTests(): void {
  cached = null;
  inflight = null;
}
