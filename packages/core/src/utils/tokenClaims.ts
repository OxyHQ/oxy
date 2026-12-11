/**
 * Decoded access-token claims, memoised per token string.
 *
 * Every request used to decode the same JWT several times (the auth preflight,
 * the cache key, the dedupe key, the expiry checks). A token is immutable, so
 * its claims are decoded once and reused until a new token replaces it. The
 * memo holds a handful of recent tokens (a client, its linked clients, a
 * rotation in flight) and never the payload of a token no longer in use.
 */
import { jwtDecode } from 'jwt-decode';
import type { Claim, TokenClaims } from '../bloom/Sources/OxyCore/TokenClaims';

export interface AccessTokenClaims {
  exp?: number;
  userId?: string;
  id?: string;
  sessionId?: string;
  [claim: string]: unknown;
}

const MEMO_SIZE = 4;
const memo = new Map<string, AccessTokenClaims | null>();

/** The token's claims, or `null` for an opaque/undecodable token. */
export function decodeTokenClaims(token: string): AccessTokenClaims | null {
  if (memo.has(token)) return memo.get(token) ?? null;
  let claims: AccessTokenClaims | null;
  try {
    claims = jwtDecode<AccessTokenClaims>(token);
  } catch {
    claims = null;
  }
  memo.set(token, claims);
  if (memo.size > MEMO_SIZE) {
    const oldest = memo.keys().next().value;
    if (oldest !== undefined) memo.delete(oldest);
  }
  return claims;
}

/** A decoded value as the Bloom lane reads it: JSON's kinds, `===` kept for primitives. */
function claimOf(value: unknown): Claim {
  if (value === undefined) return { kind: 'absent' };
  if (value === null) return { kind: 'empty' };
  if (typeof value === 'string') return { kind: 'text', _0: value };
  if (typeof value === 'number') return { kind: 'number', _0: value };
  if (typeof value === 'boolean') return { kind: 'flag', _0: value };
  return { kind: 'composite' };
}

const laneMemo = new Map<string, TokenClaims | undefined>();

/**
 * The token's claims as the credential lane (`lib/OxyCore/`, module OxyCore) reads them, or
 * `undefined` for an opaque/undecodable token. The platform's half of the lane: decoding the
 * JWT is `jwt-decode` here, and each backend's own natively.
 */
export function laneClaimsOf(token: string): TokenClaims | undefined {
  if (laneMemo.has(token)) return laneMemo.get(token);
  const raw = decodeTokenClaims(token) as Record<string, unknown> | null;
  let claims: TokenClaims | undefined;
  if (raw === null) {
    claims = undefined;
  } else {
    const act = raw.act;
    claims = {
      exp: claimOf(raw.exp),
      type: claimOf(raw.type),
      userId: claimOf(raw.userId),
      id: claimOf(raw.id),
      sub: claimOf(raw.sub),
      sessionId: claimOf(raw.sessionId),
      operatorId: claimOf(raw.operatorId),
      clientId: claimOf(raw.clientId),
      appId: claimOf(raw.appId),
      authMethodId: claimOf(raw.authMethodId),
      deviceId: claimOf(raw.deviceId),
      actorSub: claimOf(
        act && typeof act === 'object' ? (act as { sub?: unknown }).sub : undefined,
      ),
      deviceContextId: claimOf(raw.device_context_id),
      deviceSessionId: claimOf(raw.device_session_id),
      credentialId: claimOf(raw.credentialId),
      ownerAccountId: claimOf(raw.ownerAccountId),
      environment: claimOf(raw.environment),
      aud: claimOf(raw.aud),
      iss: claimOf(raw.iss),
      authority: claimOf(raw.authority),
      scopesJSON: JSON.stringify(raw.scopes),
    };
  }
  laneMemo.set(token, claims);
  if (laneMemo.size > MEMO_SIZE) {
    const oldest = laneMemo.keys().next().value;
    if (oldest !== undefined) laneMemo.delete(oldest);
  }
  return claims;
}
