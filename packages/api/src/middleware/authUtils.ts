/**
 * Shared Authentication Utilities
 *
 * Common functions used by both authMiddleware and optionalAuthMiddleware
 * to avoid code duplication and ensure consistency
 */

import type { Request } from 'express';
import type { NamedRouteParams } from '../types/routeParams';
import jwt from 'jsonwebtoken';
import { logger } from '../utils/logger';
import sessionService from '../services/session.service';
import { isSupervised } from '../services/supervisionPolicy.service';

import { OptionalAuthenticationPolicyError } from './optionalAuthError';
import { requestPathOf, resolveApplicationTokenAccess } from './applicationTokenRoutes';
import type { AccountDocument } from '../services/user.service';
import type { AccessTokenIdentity } from '../utils/sessionUtils';

export interface TokenDecoded {
  userId?: string;
  id?: string;
  _id?: string;
  sessionId?: string;
  /**
   * The central `DeviceSession.deviceId` the token was minted for. A declared
   * claim rather than an index-signature read, because `sessionDevice.ts` and
   * `accounts.ts` resolve the caller's device from it — under the old
   * `[key: string]: any` those reads were unchecked.
   */
  deviceId?: string;
  exp?: number;
  [key: string]: unknown;
}

/**
 * The optional-auth request identity.
 *
 * `_id` is the account id — the SAME field, with the same meaning, that
 * `AuthRequest.user._id` carries (see `middleware/auth.ts` for why that is the
 * unambiguous one). `id` is deliberately absent: `normalizeUser` has always
 * dropped it, because on an unauthenticated-optional path there is no handler
 * pinning it and the document's own `id` is `publicKey ?? _id`.
 */
export interface NormalizedUser {
  _id: string;
  [key: string]: unknown;
}

export interface AuthenticatedRequest extends Request<NamedRouteParams> {
  /** Session already verified by optional auth. */
  sessionId?: string;
  user?: NormalizedUser;
  /**
   * What the verified bearer resolved to (as `AuthRequest.oxyToken`): the ONE place an
   * optional-auth route learns which application a user bearer is bound to. Set only
   * with `user`, from the session row, never from a request value.
   */
  oxyToken?: AccessTokenIdentity;
}

/**
 * Extract bearer token from the Authorization header.
 */
export function extractTokenFromRequest(req: Pick<Request, 'headers'>): string | undefined {
  const authHeader = req.headers.authorization;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7);
  }

  return undefined;
}

/**
 * Resolve an OAuth access token for the userinfo endpoint.
 *
 * OIDC Core §5.3.1 requires POST support; clients may send the token in the
 * `Authorization` header (preferred) or as `access_token` in a form body.
 * Query-string tokens are explicitly rejected by the userinfo handler.
 */
export function extractOAuthUserinfoToken(req: Request): string | undefined {
  const headerToken = extractTokenFromRequest(req);
  if (headerToken) {
    return headerToken;
  }
  if (req.method !== 'POST') {
    return undefined;
  }
  const body = req.body as { access_token?: unknown } | undefined;
  const bodyToken = body?.access_token;
  return typeof bodyToken === 'string' && bodyToken.length > 0 ? bodyToken : undefined;
}

/**
 * Decode JWT token
 */
export function decodeToken(token: string): TokenDecoded | null {
  try {
    if (!process.env.ACCESS_TOKEN_SECRET) {
      logger.error('ACCESS_TOKEN_SECRET is not configured');
      return null;
    }
    return jwt.verify(token, process.env.ACCESS_TOKEN_SECRET) as TokenDecoded;
  } catch (error) {
    return null;
  }
}

/**
 * Project an account document onto the optional-auth request identity.
 *
 * Two things it does:
 *
 *  - `_id` is resolved from `_id`, falling back to `id` ONLY when `id` is not
 *    the public key. On the account document `id` is `publicKey ?? _id`, so
 *    that guard is what stops a keyed account's PUBLIC KEY from being used as
 *    an account id downstream.
 *  - `id` is DROPPED from the projection, so nothing on an optional-auth path
 *    can read an ambiguous one.
 *
 * Every caller hands over a plain object.
 */
export function normalizeUser(user: AccountDocument | null | undefined): NormalizedUser | null {
  if (!user) return null;

  const publicKey = typeof user.publicKey === 'string' ? user.publicKey : undefined;
  const fromRowId = typeof user._id === 'string' && user._id.length > 0 ? user._id : undefined;
  const fallbackId = typeof user.id === 'string' && user.id.length > 0 ? user.id : undefined;
  const userId = fromRowId || (fallbackId && fallbackId !== publicKey ? fallbackId : undefined);
  if (!userId) return null;

  const { _id, id, ...restUser } = user;

  return {
    ...restUser,
    _id: userId,
  };
}

/**
 * Validate session-based token and return normalized user
 */
export async function validateSessionToken(token: string): Promise<NormalizedUser | null> {
  try {
    const validationResult = await sessionService.validateSession(token);

    if (!validationResult?.user) {
      return null;
    }

    return normalizeUser(validationResult.user);
  } catch (error) {
    logger.debug('Session validation error', { error });
    return null;
  }
}

/**
 * Authenticate request and return normalized user (non-blocking)
 * Returns null if authentication fails (doesn't throw)
 */
export async function authenticateRequestNonBlocking(
  req: Request,
  requireAuth = false,
): Promise<{
  user: NormalizedUser | null;
  source: 'header' | null;
  sessionId?: string;
  token?: AccessTokenIdentity;
}> {
  const token = extractTokenFromRequest(req);
  const source = req.headers.authorization ? 'header' : null;

  if (!token) {
    if (requireAuth && req.headers.authorization !== undefined)
      throw new OptionalAuthenticationPolicyError(401, 'Invalid bearer authorization');
    return { user: null, source };
  }

  if (requireAuth) {
    try {
      const result = await sessionService.validateSession(token, {
        allowSupervisedPolicyEvaluation: true,
        throwOnError: true,
      });
      if (!result) throw new OptionalAuthenticationPolicyError(401, 'Invalid or expired session');
      if (
        (await isSupervised(result.session.userId)) ||
        (result.session.operatedByUserId && (await isSupervised(result.session.operatedByUserId)))
      ) {
        throw new OptionalAuthenticationPolicyError(
          403,
          'Reviewed consumer authorization is required',
        );
      }
      // A third-party application's token is the person only on the routes
      // declared for it (`applicationTokenRoutes.ts`). Anywhere else an
      // optional-auth route answers it as it answers nobody: public content,
      // none of the person's.
      if (!(await resolveApplicationTokenAccess(result.token, req.method, requestPathOf(req))).ok) {
        return { user: null, source };
      }
      return {
        user: normalizeUser(result.user),
        source,
        sessionId: result.session.sessionId,
        ...(result.token ? { token: result.token } : {}),
      };
    } catch (error) {
      if (error instanceof OptionalAuthenticationPolicyError) throw error;
      throw new OptionalAuthenticationPolicyError(503, 'Session authority is unavailable');
    }
  }

  const decoded = decodeToken(token);
  if (!decoded) {
    return { user: null, source };
  }

  // Only session-based tokens are supported
  if (!decoded.sessionId) {
    return { user: null, source };
  }

  let user: NormalizedUser | null = null;
  let identity: AccessTokenIdentity | undefined;
  try {
    const result = await sessionService.validateSession(token);
    if (
      result?.user &&
      (await resolveApplicationTokenAccess(result.token, req.method, requestPathOf(req))).ok
    ) {
      user = normalizeUser(result.user);
      identity = result.token;
    }
  } catch (error) {
    logger.debug('Session validation error', { error });
  }
  return {
    user,
    source,
    ...(user ? { sessionId: decoded.sessionId } : {}),
    ...(user && identity ? { token: identity } : {}),
  };
}
