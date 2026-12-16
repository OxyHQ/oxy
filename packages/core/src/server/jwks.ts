/**
 * Cached resolver for an Oxy-published Ed25519 JWKS.
 *
 * An Oxy-signed short-lived token a service verifies offline — an app
 * assertion (ADR 0045) — names its signing key by `kid`; this fetches and
 * caches the published set that key comes from.
 */

import { createPublicKey, type KeyObject } from 'node:crypto';

const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const JWKS_CACHE_MS = 5 * 60 * 1000;
const JWKS_REFRESH_FLOOR_MS = 60 * 1000;
/** After a failed read, the next attempt waits at least this long: an outage is not a fetch per request. */
const JWKS_RETRY_FLOOR_MS = 5 * 1000;
/** How long the last key set read stays usable while Oxy's JWKS cannot be read (last-known-good). */
export const JWKS_MAX_STALE_MS = 6 * 60 * 60 * 1000;
const JWKS_FETCH_TIMEOUT_MS = 5_000;
const JWKS_MAX_BYTES = 64 * 1024;
const JWKS_MAX_KEYS = 20;

function parseJwks(value: unknown): Map<string, KeyObject> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('JWKS is malformed');
  const keys = (value as { keys?: unknown }).keys;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > JWKS_MAX_KEYS)
    throw new Error('JWKS has an invalid key set');
  const result = new Map<string, KeyObject>();
  for (const entry of keys) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
      throw new Error('JWKS key is malformed');
    const key = entry as Record<string, unknown>;
    if (
      key.kty !== 'OKP' ||
      key.crv !== 'Ed25519' ||
      key.alg !== 'EdDSA' ||
      key.use !== 'sig' ||
      typeof key.x !== 'string' ||
      typeof key.kid !== 'string' ||
      !KEY_ID_PATTERN.test(key.kid) ||
      Object.prototype.hasOwnProperty.call(key, 'd') ||
      result.has(key.kid)
    )
      throw new Error('JWKS key is unsupported');
    const x = Buffer.from(key.x, 'base64url');
    if (x.length !== 32 || x.toString('base64url') !== key.x)
      throw new Error('JWKS key is not Ed25519');
    result.set(
      key.kid,
      createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key.x }, format: 'jwk' }),
    );
  }
  return result;
}

/**
 * Oxy's key set could not be read (unreachable, an error status, a malformed or oversized answer) and no key set read
 * within {@link JWKS_MAX_STALE_MS} holds the key asked for. Transient: the token is neither valid nor invalid, so a
 * caller answers "try again" (503), never "refused".
 */
export class OxyJwksUnavailableError extends Error {
  /** What failed underneath (the fetch, the status, the parse). */
  readonly cause?: unknown;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'OxyJwksUnavailableError';
    this.cause = options?.cause;
  }
}

export interface OxyJwksKeyResolverOptions {
  readonly jwksUrl: string;
  readonly fetch?: typeof fetch;
  readonly clock?: () => number;
}

/**
 * Cached Ed25519 JWKS resolver.
 *
 * - A key in a key set read within the last five minutes is served from the cache; an unknown `kid` against a fresh
 *   set resolves to `undefined` (no such key: the token is invalid), and refreshes at most once a minute, so a flood of
 *   forged key ids cannot turn into a flood of fetches.
 * - When the set cannot be read, the last one read is still served for up to {@link JWKS_MAX_STALE_MS}
 *   (last-known-good). Past that, or for a key it does not hold, the resolver throws {@link OxyJwksUnavailableError}:
 *   "cannot say", never "no such key". A failed read is retried at most every five seconds.
 */
export function createOxyJwksKeyResolver(
  options: OxyJwksKeyResolverOptions,
): (keyId: string) => Promise<KeyObject | undefined> {
  const fetchImpl = options.fetch ?? fetch;
  const clock = options.clock ?? Date.now;
  let keys = new Map<string, KeyObject>();
  /** When `keys` was read; it is fresh until `fetchedAt + JWKS_CACHE_MS`. */
  let fetchedAt = Number.NEGATIVE_INFINITY;
  let lastAttemptAt = Number.NEGATIVE_INFINITY;
  /** Why the last read failed, or `null` when it succeeded. */
  let lastFailure: unknown = null;
  let pending: Promise<void> | undefined;

  const refresh = async (): Promise<void> => {
    if (pending) return pending;
    lastAttemptAt = clock();
    pending = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), JWKS_FETCH_TIMEOUT_MS);
      try {
        const response = await fetchImpl(options.jwksUrl, {
          method: 'GET',
          headers: { accept: 'application/json' },
          redirect: 'error',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`JWKS returned HTTP ${response.status}`);
        const body = await response.text();
        if (Buffer.byteLength(body, 'utf8') > JWKS_MAX_BYTES)
          throw new Error('JWKS exceeds the size limit');
        keys = parseJwks(JSON.parse(body) as unknown);
        fetchedAt = clock();
        lastFailure = null;
      } catch (error) {
        lastFailure = error;
        throw error;
      } finally {
        clearTimeout(timer);
      }
    })();
    try {
      await pending;
    } finally {
      pending = undefined;
    }
  };

  return async (keyId: string) => {
    const now = clock();
    const fresh = fetchedAt + JWKS_CACHE_MS > now;
    const cached = keys.get(keyId);
    if (cached && fresh) return cached;
    const floor = fresh ? JWKS_REFRESH_FLOOR_MS : JWKS_RETRY_FLOOR_MS;
    if (now - lastAttemptAt >= floor) {
      try {
        await refresh();
      } catch {
        // Decided below: the last-known-good set, or "cannot say".
      }
    }
    const at = clock();
    // A fresh set (just read, or read within the cache window) answers for every key id, unknown ones included.
    if (fetchedAt + JWKS_CACHE_MS > at) return keys.get(keyId);
    const lastKnownGood = fetchedAt + JWKS_MAX_STALE_MS > at ? keys.get(keyId) : undefined;
    if (lastKnownGood) return lastKnownGood;
    throw new OxyJwksUnavailableError(`Oxy's JWKS cannot be read (${options.jwksUrl})`, {
      cause: lastFailure,
    });
  };
}
