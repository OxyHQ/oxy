import { supervisionProfiles } from '../db/schema/supervision';
import { inArray } from 'drizzle-orm';
import { hasOrganizationOperatingAuthority } from './organizationAuthority.service';
import { supervisionValidAfter } from './supervisionPolicy.service';
import { and, desc, asc, eq, gt, gte, isNull, ne, or, sql } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../config/postgres';
import { sessions } from '../db/schema/sessions';
import { users } from '../db/schema/users';
import { organizationProfiles } from '../db/schema/organizationProfiles';
/**
 * The user half of `getSessionWithUser` — the value that becomes `req.user`.
 *
 * `userService.readAccountDocument` is the SAME serializer `PUT /users/resolve`
 * returns, so the authenticated request's view of an
 * account and the API's own document view of it cannot describe it differently.
 * It reads through `publicColumns(users)`, which is strictly narrower than the
 * `.select('-password')` this replaces: the contact-discovery hashes, the raw
 * phone number and the refresh token no longer ride on `req.user` at all.
 */
import { userService, type AccountDocument } from './user.service';
import { logger } from '../utils/logger';
import { DatabaseReadOnlyError, isDatabaseReadOnlyError } from '../utils/databaseReadOnly';
import { ServiceUnavailableError } from '../utils/error';
import sessionCache, { type CachedSession } from '../utils/sessionCache';
import userCache from '../utils/userCache';
import securityActivityService from './securityActivityService';
import {
  extractDeviceInfo,
  generateDeviceFingerprint,
  registerDevice,
  deriveServiceDeviceId,
} from '../utils/deviceUtils';
import {
  checkAccessTokenBinding,
  generateSessionTokens,
  tokenBindingFromRow,
  validateAccessToken,
  validateRefreshToken,
  type AccessTokenBinding,
  type SessionTokenBindingRow,
} from '../utils/sessionUtils';
import deviceSessionService from './deviceSession.service';
import { readLiveAgentKey } from './agentKeyAuthority.service';
import { verifyHostToken } from './hostTokenAuthority.service';
import { userAuthMethods } from '../db/schema/userAuthMethods';
import { broadcastDeviceState } from '../utils/socket';
import {
  announceSessionRevocations,
  announceUserSessionsRevoked,
  deactivateSessionRows,
} from './sessionRevocation.service';
import { sessionActorScope } from './sessionActorScope';
import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import type {
  SessionValidationResult,
  SessionCreateOptions,
  SessionRefreshResult,
} from '../types/session.types';

type SessionReachability = {
  sessionId: string;
  subjectId: string;
  principalId: string;
  deviceId: string;
  /** When supplied, require this application binding to survive until the lock. */
  applicationId?: string | null;
};
type SessionDeactivationOptions =
  | { expectedXmin: string; reachableFrom?: SessionReachability }
  | { expectedXmin?: never; reachableFrom: SessionReachability };

export class ActingSessionChangedError extends Error {
  constructor() {
    super('The acting session changed');
  }
}

async function withLockedActingSession<T>(
  acting: SessionReachability,
  write: (tx: DatabaseOrTransaction) => Promise<T>,
): Promise<T> {
  // Lock the acting row through the write; cross-requests can deadlock, so a
  // database abort must propagate and no notifications are sent before commit.
  return getDb().transaction(async (tx) => {
    const [current] = await tx
      .select({ sessionId: sessions.sessionId })
      .from(sessions)
      .where(
        and(
          eq(sessions.sessionId, acting.sessionId),
          eq(sessions.deviceId, acting.deviceId),
          eq(sessions.isActive, true),
          gt(sessions.expiresAt, new Date()),
          sessionActorScope(acting.subjectId, acting.principalId),
          ...(acting.applicationId === undefined
            ? []
            : [
                acting.applicationId === null
                  ? isNull(sessions.applicationId)
                  : eq(sessions.applicationId, acting.applicationId),
              ]),
        ),
      )
      .for('update');
    if (!current) throw new ActingSessionChangedError();
    return write(tx);
  });
}

/**
 * The half of `SessionTokenBindingRow` a MINT decides. `sessionId` and `userId`
 * are the row's identity — the mint already holds both and never derives them
 * from the binding — so what is left is exactly the set of columns the write
 * spreads and the set of claims `tokenBindingFromRow` reads. Naming it keeps
 * those two in step: a binding column added to the row shape stops compiling
 * here until the mint decides a value for it.
 *
 * `scopes` is re-declared mutable. The row shape says `readonly` because a
 * reader must not edit the grant it was handed; this value is the one being
 * WRITTEN to `sessions.scopes`, and drizzle's insert/update types take the
 * column's own `string[]`.
 */
type SessionBinding = Omit<SessionTokenBindingRow, 'sessionId' | 'userId' | 'scopes'> & {
  scopes: string[];
  authMethodId: string | null;
  authMethodOwnerId: string | null;
};

const SESSION_EXPIRES_IN = 7 * 24 * 60 * 60 * 1000; // 7 days
const TOKEN_ROTATION_GRACE_PERIOD_MS = 30_000; // 30 seconds grace period for concurrent tab refreshes

/**
 * A mint rotates a stored access token that expires within this many seconds,
 * instead of handing it back.
 *
 * Clients re-mint 60 seconds before `exp` (`@oxy.so/core`'s refresh lead), so
 * a mint that returned any unexpired stored token answered that re-mint with
 * the very token it was replacing. Older clients took that as success and asked
 * again on every request and scheduler tick until the device mint's 30/min
 * budget ran out, and the resulting 429 cooldown outlived the token — the next
 * request went out with no bearer and the app signed itself out
 * (OxyHQ/Mention#1140). Two minutes clears the client's lead window plus
 * ordinary clock skew, so a re-mint inside that window always gets a fresh
 * token and one mint is enough.
 */
export const MINT_ROTATES_WITHIN_SECONDS = 120;

/**
 * How often a managed-account session (one minted by switching INTO an account,
 * carrying `operatedByUserId`) re-verifies that the operator still holds
 * `account:act_as`, on the per-request VALIDATE path. The REFRESH path always
 * re-checks (bypassing this throttle) so a revoked operator can never refresh
 * indefinitely. 60s caps the per-request membership lookups while keeping
 * revocation latency on the read path bounded.
 */
const MANAGED_SESSION_RECHECK_MS = 60_000;

/**
 * Last time (epoch ms) a managed session's operator membership was re-verified
 * on the validate path, keyed by sessionId. Only managed sessions are tracked;
 * entries are removed when the session is deactivated.
 */
const managedSessionRecheckAt = new Map<string, number>();

/**
 * The columns of a `sessions` row this service reads.
 *
 * Named EXPLICITLY rather than `select()`-ing the table: `access_token`,
 * `refresh_token` and `previous_refresh_token` are registered in
 * `db/schema/protectedColumns.ts`, and a bare `select()` against `sessions`
 * fails the repo-wide gate in `schema/__tests__/protectedColumns.test.ts`. This
 * service is the one place that legitimately needs the token columns — it mints
 * and rotates them — so it opts in by naming them, which is exactly the
 * greppable shape that registry asks for.
 */
const SESSION_COLUMNS = {
  id: sessions.id,
  sessionId: sessions.sessionId,
  userId: sessions.userId,
  deviceId: sessions.deviceId,
  deviceName: sessions.deviceName,
  deviceType: sessions.deviceType,
  platform: sessions.platform,
  browser: sessions.browser,
  os: sessions.os,
  lastActiveAt: sessions.lastActiveAt,
  userAgent: sessions.userAgent,
  deviceFingerprint: sessions.deviceFingerprint,
  accessToken: sessions.accessToken,
  refreshToken: sessions.refreshToken,
  previousRefreshToken: sessions.previousRefreshToken,
  tokenRotatedAt: sessions.tokenRotatedAt,
  operatedByUserId: sessions.operatedByUserId,
  authMethodId: sessions.authMethodId,
  authMethodOwnerId: sessions.authMethodOwnerId,
  // The access-token v2 binding. Selected on every read because it is what
  // `validateSession` checks the presented token's claims against and what
  // every re-mint reproduces — a session read that omitted it would mint a
  // token asserting less than the row knows.
  applicationId: sessions.applicationId,
  clientId: sessions.clientId,
  scopes: sessions.scopes,
  deviceSessionId: sessions.deviceSessionId,
  deviceContextId: sessions.deviceContextId,
  isActive: sessions.isActive,
  expiresAt: sessions.expiresAt,
  lastRefresh: sessions.lastRefresh,
  createdAt: sessions.createdAt,
  updatedAt: sessions.updatedAt,
} as const;

/**
 * An id column's value, or `undefined` when it holds none.
 *
 * Both columns this reads (`sessions.user_id`, `sessions.operated_by_user_id`)
 * are `text`, so this is only the empty-string/NULL check. There is no 24-hex
 * length check — it would REJECT every uuid v7 id — and no "value may be a
 * populated user document" branch: `getSessionWithUser` never swaps the user
 * into `session.userId` (see its closing note), so a document cannot reach
 * here.
 */
function extractUserId(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  return value.length > 0 ? value : undefined;
}

/**
 * The access-token v2 binding a live session row describes (issue #937,
 * Phase 6). The ROW is the authority in both directions: this is what a re-mint
 * puts into the claims, and what `validateSession` checks a presented token's
 * claims back against — see `tokenBindingFromRow`, which derives the claims and
 * carries the reason the actor/subject split is written in exactly one place.
 */
function tokenBindingOf(session: CachedSession): AccessTokenBinding {
  return tokenBindingFromRow(bindingRowOf(session), session.deviceId);
}

/** The same row, in the shape `checkAccessTokenBinding` validates against. */
function bindingRowOf(session: CachedSession): SessionTokenBindingRow {
  return {
    sessionId: session.sessionId,
    userId: session.userId,
    operatedByUserId: session.operatedByUserId,
    applicationId: session.applicationId,
    clientId: session.clientId,
    deviceSessionId: session.deviceSessionId,
    deviceContextId: session.deviceContextId,
    scopes: session.scopes,
  };
}

/**
 * Whether a stored access token still describes the binding its row now
 * carries. Read by `getAccessToken`, which is the one seam that hands back a
 * STORED token instead of minting a fresh one — so it is also the only place a
 * token can go stale relative to its row (the binding is written after the
 * mint on the device-login lane, and a v1 token predates the binding
 * entirely). A mismatch means re-mint, never "serve it anyway".
 */
function storedTokenMatchesBinding(session: CachedSession): boolean {
  const validation = validateAccessToken(session.accessToken);
  if (!validation.valid || !validation.payload) return false;
  return (
    checkAccessTokenBinding(validation.payload, bindingRowOf(session)).ok &&
    validation.payload.ver === 2
  );
}

class SessionService {
  /**
   * For a managed-account session (minted by switching INTO an account, carrying
   * `operatedByUserId`), confirm the operator STILL holds `account:act_as` over
   * the account (`userId`). If membership was revoked/downgraded, the session is
   * deactivated and `false` is returned so the caller treats it as invalid —
   * this is what makes a managed-account session REVOCABLE and bounded.
   *
   * Ordinary first-party sessions (no `operatedByUserId`) pass through untouched.
   * On the per-request validate path the check is throttled to
   * `MANAGED_SESSION_RECHECK_MS`; pass `force` (the refresh path) to bypass it so
   * a revoked operator can never refresh indefinitely.
   *
   * `account.service` is imported LAZILY so the session-service module graph does
   * not statically load `account.service` (which would couple every session
   * consumer to it).
   */
  private async ensureManagedSessionAuthorized(
    session: Pick<
      CachedSession,
      'sessionId' | 'userId' | 'operatedByUserId' | 'authMethodId' | 'authMethodOwnerId'
    >,
    opts: { force?: boolean; throwOnError?: boolean; preserveOnUnconfirmedNegative?: boolean } = {},
  ): Promise<boolean> {
    if (!(await hasOrganizationOperatingAuthority(session.userId))) return false;
    if (session.authMethodId) {
      try {
        if (
          !session.authMethodOwnerId ||
          !(await readLiveAgentKey({
            authMethodId: session.authMethodId,
            authMethodOwnerId: session.authMethodOwnerId,
          }))
        )
          return false;
      } catch {
        if (opts.throwOnError) throw new ServiceUnavailableError('Session authority unavailable');
        return false; // no stale positive cache for autonomous credentials
      }
    }
    const operatorId = extractUserId(session.operatedByUserId);
    if (!operatorId) {
      return true; // ordinary session (no operator) — nothing to bind
    }

    const sessionId = session.sessionId;
    if (!opts.force) {
      const last = managedSessionRecheckAt.get(sessionId);
      if (last && Date.now() - last < MANAGED_SESSION_RECHECK_MS) {
        return true; // re-verified recently on the validate path
      }
    }

    // The account this session belongs to. `sessions.user_id` is a plain `text`
    // foreign key, so the id is the id.
    const accountId = extractUserId(session.userId);
    if (!accountId) {
      return true;
    }

    try {
      const { accountService } = await import('./account.service.js');
      const role = await accountService.verifyActingAs(operatorId, accountId);
      if (!role) {
        if (opts.preserveOnUnconfirmedNegative) return false;
        await this.deactivateSession(sessionId);
        managedSessionRecheckAt.delete(sessionId);
        logger.info('[SessionService] Managed-account session revoked — operator lost act_as', {
          sessionId: sessionId.substring(0, 8),
          operatorId,
          accountId,
        });
        return false;
      }
      managedSessionRecheckAt.set(sessionId, Date.now());
      return true;
    } catch (error) {
      // FAIL CLOSED. This used to return `true` — "never hard-fail auth on a
      // transient lookup error" — which made a database fault an ANSWER: for as
      // long as the membership read was broken, every managed-account session on
      // the platform authorized itself, including the ones whose `account:act_as`
      // had just been revoked. That is the whole grant this check exists to be
      // able to withdraw, and it is not a grant that may be extended by an
      // outage. `verifyActingAs` already fails closed on every negative it can
      // establish; an unanswerable question is not weaker evidence than "no
      // membership", it is no evidence at all.
      //
      // The session is NOT deactivated: an unanswered question is not a
      // revocation, and destroying a session on a flaky read would turn a blip
      // into a sign-out the user has to recover from. The recheck timestamp is
      // deliberately not written either, so the very next request re-asks rather
      // than inheriting this failure for the throttle window.
      logger.error(
        '[SessionService] Managed-session act_as re-check failed — failing closed',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'ensureManagedSessionAuthorized',
          sessionId: sessionId.substring(0, 8),
        },
      );
      if (opts.throwOnError) throw new ServiceUnavailableError('Session authority unavailable');
      return false;
    }
  }

  /**
   * Get session by sessionId with caching
   *
   * Optimized for high-scale usage with in-memory caching to minimize database queries.
   * Cache is automatically managed with TTL and cleanup.
   *
   * @param sessionId - The session ID to lookup
   * @param useCache - Whether to use cache (default: true)
   * @returns Session object or null if not found or expired
   */
  async getSession(
    sessionId: string,
    useCache = true,
    options: { throwOnError?: boolean } = {},
  ): Promise<CachedSession | null> {
    try {
      // Try cache first
      if (useCache) {
        const cached = sessionCache.get(sessionId);
        if (cached) {
          return cached;
        }
      }

      // Fallback to database. `is_active` + `expires_at > now()` are filtered
      // HERE — the expiry sweep is housekeeping only, and
      // relying on it would turn its interval into a live-credential window.
      const [session] = await getDb()
        .select(SESSION_COLUMNS)
        .from(sessions)
        .where(
          and(
            eq(sessions.sessionId, sessionId),
            eq(sessions.isActive, true),
            gt(sessions.expiresAt, new Date()),
          ),
        )
        .limit(1);

      if (!session) {
        return null;
      }

      // Cache the session
      if (useCache) {
        sessionCache.set(sessionId, session);
      }

      return session;
    } catch (error) {
      logger.error(
        '[SessionService] Failed to get session',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'getSession',
        },
      );
      if (options.throwOnError) throw new ServiceUnavailableError('Session authority unavailable');
      // Return null on error to allow graceful degradation
      // Caller should handle null case appropriately
      return null;
    }
  }

  /**
   * Get session with user populated
   *
   * Optimized for high-scale usage with caching. When cache hit occurs,
   * still requires a user lookup as user data is not cached with session
   * (by design, to keep cache size manageable and user data fresh).
   *
   * @param sessionId - The session ID to lookup
   * @param options - Configuration options
   * @param options.useCache - Whether to use cache (default: true)
   * @returns Session and user object, or null if not found
   */
  async getSessionWithUser(
    sessionId: string,
    options: { useCache?: boolean; throwOnError?: boolean } = {},
  ): Promise<{ session: CachedSession; user: AccountDocument } | null> {
    try {
      const { useCache = true } = options;
      // There is no `select` option: `readAccountDocument` reads through
      // `publicColumns(users)`, which withholds every protected column.

      // Try cache first for session (fast path)
      if (useCache) {
        const cached = sessionCache.get(sessionId);
        if (cached) {
          // Extract userId from cached session (handles various formats)
          const userId = extractUserId(cached.userId);

          if (!userId) {
            sessionCache.invalidate(sessionId);
          } else {
            const cachedUser = userCache.get(userId);
            if (cachedUser) {
              return { session: cached, user: cachedUser };
            }

            const user = await userService.readAccountDocument(userId);
            if (user) {
              userCache.set(userId, user);
              return { session: cached, user };
            }

            sessionCache.invalidate(sessionId);
            return null;
          }
        }
      }

      const [sessionRow] = await getDb()
        .select(SESSION_COLUMNS)
        .from(sessions)
        .where(
          and(
            eq(sessions.sessionId, sessionId),
            eq(sessions.isActive, true),
            gt(sessions.expiresAt, new Date()),
          ),
        )
        .limit(1);

      if (!sessionRow?.userId) {
        return null;
      }

      if (useCache) {
        sessionCache.set(sessionId, sessionRow);
      }

      const userId = sessionRow.userId;
      let user = useCache ? userCache.get(userId) : undefined;

      if (!user) {
        const userDoc = await userService.readAccountDocument(userId);
        if (!userDoc) {
          return null;
        }
        user = userDoc;
        if (useCache) {
          userCache.set(userId, user);
        }
      }

      // The user rides beside the session in the returned pair rather than
      // being swapped into `session.userId`, so `session.userId` stays the id it
      // is declared to be.
      return { session: sessionRow, user };
    } catch (error) {
      logger.error(
        '[SessionService] Failed to get session with user',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'getSessionWithUser',
          sessionId,
        },
      );
      if (options.throwOnError) throw new ServiceUnavailableError('Session authority unavailable');
      // Return null on error for graceful degradation - consistent error handling pattern
      // Caller should handle null case appropriately
      return null;
    }
  }

  /**
   * Validate session by access token
   *
   * High-performance session validation with caching and token verification.
   * Returns session and user data for use in authentication middleware.
   *
   * @param accessToken - The JWT access token to validate
   * @returns Validation result with session, user, and payload, or null if invalid
   */
  async validateSession(
    accessToken: string,
    options: {
      allowSupervisedPolicyEvaluation?: boolean;
      throwOnError?: boolean;
      liveSession?: boolean;
    } = {},
  ): Promise<SessionValidationResult | null> {
    return this.validateSessionAgainst(accessToken, options, 'cached');
  }

  /**
   * `validateSession` against the session row as `row` reads it: `'cached'`
   * (this task's cache first, the ordinary path) or `'live'` (the database).
   *
   * A binding refused against a CACHED row is not a verdict. The cache's local
   * tier is per task and lives five minutes, and a Redis `invalidate` from
   * another task does not reach it, so it can hold the row as it was before
   * another task re-bound it. The device-flow claim is exactly that: the
   * approval creates the session (cached by the task that served it), the
   * claim binds it to its device context on another task and mints from the
   * row, and the claimant's first request lands on the approving task, whose
   * copy has no device context — `device_session_mismatch` for a token minted
   * a moment ago from the row itself. So a refusal against the cache is asked
   * again of the row, once; the row decides, and its answer replaces the copy.
   */
  private async validateSessionAgainst(
    accessToken: string,
    options: {
      allowSupervisedPolicyEvaluation?: boolean;
      throwOnError?: boolean;
      liveSession?: boolean;
    },
    row: 'cached' | 'live',
  ): Promise<SessionValidationResult | null> {
    try {
      const validationResult = validateAccessToken(accessToken, {
        throwOnUnavailable: options.liveSession,
      });
      if (!validationResult.valid || !validationResult.payload?.sessionId) {
        return null;
      }

      const sessionId = validationResult.payload.sessionId;
      const result = options.liveSession
        ? await this.getLiveSessionWithUser(sessionId)
        : await this.getSessionWithUser(sessionId, { useCache: row === 'cached' });
      if (!result) {
        return null;
      }

      let { session, user } = result;
      // The profile rows decide, never the cached session or user: read through
      // the supervision authority cache (≤ 5 s, invalidated on every task when
      // enrolment changes), and a failed read throws into the catch below.
      const supervised = (
        await Promise.all(
          [session.userId, ...(session.operatedByUserId ? [session.operatedByUserId] : [])].map(
            (accountId) => supervisionValidAfter(accountId),
          ),
        )
      ).flat();
      if (supervised.length) {
        // No cached identity, old session or managed-account context can bypass enrollment.
        if (!options.allowSupervisedPolicyEvaluation || session.operatedByUserId) {
          if (options.liveSession) throw new ServiceUnavailableError('Session policy unavailable');
          return null;
        }
        const live = options.liveSession
          ? await this.getLiveSessionWithUser(sessionId, { freshUser: true })
          : await this.getSessionWithUser(sessionId, { useCache: false });
        if (!live) return null;
        if (supervised.some((validAfter) => live.session.createdAt <= validAfter)) {
          if (options.liveSession) throw new ServiceUnavailableError('Session policy unavailable');
          return null;
        }
        session = live.session;
        user = live.user;
        if (user.accountStatus !== 'active' || user.reputationTier === 'restricted') {
          if (options.liveSession) throw new ServiceUnavailableError('Session policy unavailable');
          return null;
        }
      }

      // A managed-account session is only valid while its operator still holds
      // act_as over the account. Revoked membership → deactivate + reject.
      if (
        !(await this.ensureManagedSessionAuthorized(session, {
          throwOnError: options.liveSession,
          preserveOnUnconfirmedNegative: options.liveSession,
        }))
      ) {
        if (options.liveSession) throw new ServiceUnavailableError('Session policy unavailable');
        return null;
      }

      // Resource-server validation (issue #937, Phase 6). The signature and
      // expiry were proven above; this proves the token still describes THIS
      // session — issuer, audience, `sid`, subject, actor, authorized party,
      // device context and scopes, all against the row. A v1 token asserted
      // none of it and resolves to the row's own binding while the migration
      // window is open.
      const binding = checkAccessTokenBinding(validationResult.payload, bindingRowOf(session), {
        acceptHost: true,
      });
      if (!binding.ok) {
        if (row === 'cached' && !options.liveSession) {
          return this.validateSessionAgainst(accessToken, options, 'live');
        }
        logger.warn('[SessionService] Access token rejected by binding check', {
          component: 'SessionService',
          method: 'validateSession',
          sessionId: sessionId.substring(0, 8),
          reason: binding.reason,
        });
        return null;
      }
      // An application token (ADR 0058) is believed only once its platform
      // credential and its application are re-read live.
      let identity = binding.identity;
      if (binding.host) {
        const host = await verifyHostToken(binding.host);
        if (!host) {
          logger.warn('[SessionService] Application token rejected by host check', {
            component: 'SessionService',
            method: 'validateSession',
            sessionId: sessionId.substring(0, 8),
            platform: binding.host.platform,
          });
          return null;
        }
        identity = { ...identity, host };
      }

      // The live row agreed where this task's copy did not: the copy is stale,
      // and the row replaces it so the next request does not ask again.
      if (row === 'live' && !options.liveSession) {
        sessionCache.set(sessionId, session);
      }

      if (sessionCache.shouldUpdateLastActive(sessionId)) {
        this.updateLastActivity(sessionId).catch(() => {
          // Silently fail - non-critical operation
        });
      }

      return {
        session,
        user,
        payload: validationResult.payload,
        token: identity,
      };
    } catch (error) {
      // The database's read-only freeze is not a dead session: `null` here
      // reaches the client as a 401 (`no_active_session` on the mint), which
      // the SDK takes as signed out. Thrown, it is a 503 with Retry-After.
      if (isDatabaseReadOnlyError(error)) throw new DatabaseReadOnlyError();
      logger.error(
        '[SessionService] Session validation failed',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'validateSession',
        },
      );
      if (options.liveSession) throw new ServiceUnavailableError('Session authority unavailable');
      if (options.throwOnError) throw error;
      return null;
    }
  }

  private async getLiveSessionWithUser(
    sessionId: string,
    options: { freshUser?: boolean } = {},
  ): Promise<{ session: CachedSession; user: AccountDocument } | null> {
    const session = await this.readLiveSessionRow(sessionId);
    if (!session) return null;
    let user = options.freshUser ? undefined : userCache.get(session.userId);
    if (!user) {
      user = (await userService.readAccountDocument(session.userId)) ?? null;
      if (user && !options.freshUser) userCache.set(session.userId, user);
    }
    if (!user) throw new ServiceUnavailableError('Session user unavailable');
    return { session, user };
  }

  private async readLiveSessionRow(sessionId: string): Promise<CachedSession | null> {
    // The recovery check and row share one SQL statement, connection and snapshot.
    // A physical read replica cannot authoritatively report a missing session.
    const [result] = await getDb()
      .select({
        inRecovery: sql<boolean>`pg_catalog.pg_is_in_recovery()`,
        session: SESSION_COLUMNS,
      })
      .from(sql`(select 1) as live_session_authority`)
      .leftJoin(
        sessions,
        and(
          eq(sessions.sessionId, sessionId),
          eq(sessions.isActive, true),
          gt(sessions.expiresAt, sql`now()`),
        ),
      )
      .limit(1);
    if (!result || result.inRecovery !== false)
      throw new ServiceUnavailableError('Session authority is not a writable primary');
    return result.session?.sessionId ? result.session : null;
  }

  /**
   * Live proofs for bounded realtime recipients. No session/user caches, token mint or DTO disclosure.
   * Signature and exact row binding use the same canonical verifiers as validateSession.
   */
  async validateSessionProofs(
    accessTokens: string[],
  ): Promise<Array<{ session: CachedSession; supervised: boolean } | null>> {
    const proofs = accessTokens.map((token) => validateAccessToken(token));
    const ids = [
      ...new Set(
        proofs.flatMap((proof) =>
          proof.valid && proof.payload?.sessionId ? [proof.payload.sessionId] : [],
        ),
      ),
    ];
    if (!ids.length) return proofs.map(() => null);
    const db = getDb();
    const rows = await db
      .select(SESSION_COLUMNS)
      .from(sessions)
      .where(
        and(
          inArray(sessions.sessionId, ids),
          eq(sessions.isActive, true),
          gt(sessions.expiresAt, new Date()),
        ),
      );
    const accountIds = [
      ...new Set(
        rows.flatMap((row) => [
          row.userId,
          ...(row.operatedByUserId ? [row.operatedByUserId] : []),
        ]),
      ),
    ];
    if (!accountIds.length) return proofs.map(() => null);
    const [accounts, supervision] = await Promise.all([
      db
        .select({
          id: users.id,
          kind: users.kind,
          status: users.accountStatus,
          reputation: users.reputationTier,
          claimStatus: organizationProfiles.claimStatus,
          organizationStatus: organizationProfiles.status,
        })
        .from(users)
        .leftJoin(organizationProfiles, eq(organizationProfiles.accountId, users.id))
        .where(inArray(users.id, accountIds)),
      db
        .select({
          childAccountId: supervisionProfiles.childAccountId,
          sessionsValidAfter: supervisionProfiles.sessionsValidAfter,
        })
        .from(supervisionProfiles)
        .where(
          and(
            inArray(supervisionProfiles.childAccountId, accountIds),
            ne(supervisionProfiles.status, 'ended'),
          ),
        ),
    ]);
    const accountMap = new Map(accounts.map((account) => [account.id, account]));
    const supervisionMap = new Map(supervision.map((profile) => [profile.childAccountId, profile]));
    const sessionMap = new Map(rows.map((row) => [row.sessionId, row]));
    const available = (id: string) => {
      const account = accountMap.get(id);
      return (
        account?.status === 'active' &&
        account.reputation !== 'restricted' &&
        (account.kind !== 'organization' ||
          (account.claimStatus === 'claimed' && account.organizationStatus === 'active'))
      );
    };
    // Same actor/key can back multiple sockets. Re-prove special authority once per request, never across requests.
    const authority = new Map<string, Promise<boolean>>();
    return Promise.all(
      proofs.map(async (proof) => {
        if (!proof.valid || !proof.payload?.sessionId) return null;
        const session = sessionMap.get(proof.payload.sessionId);
        if (
          !session ||
          !available(session.userId) ||
          (session.operatedByUserId && !available(session.operatedByUserId))
        )
          return null;
        const supervised = supervisionMap.get(session.userId);
        if (
          (supervised ||
            (session.operatedByUserId && supervisionMap.has(session.operatedByUserId))) &&
          (session.operatedByUserId ||
            (supervised && session.createdAt <= supervised.sessionsValidAfter))
        )
          return null;
        const binding = checkAccessTokenBinding(proof.payload, bindingRowOf(session), {
          acceptHost: true,
        });
        if (!binding.ok) return null;
        // An application token (ADR 0058) stands only while its platform
        // credential and its application do.
        if (binding.host && !(await verifyHostToken(binding.host))) return null;
        if (session.operatedByUserId || session.authMethodId) {
          const key = JSON.stringify([
            session.userId,
            session.operatedByUserId,
            session.authMethodId,
            session.authMethodOwnerId,
          ]);
          let pending = authority.get(key);
          if (!pending) {
            pending = this.ensureManagedSessionAuthorized(session, { force: true });
            authority.set(key, pending);
          }
          if (!(await pending)) return null;
        }
        return { session, supervised: !!supervised };
      }),
    );
  }

  /**
   * Update session last activity (non-blocking, batched)
   *
   * Optimized for high-scale usage - updates are batched and throttled
   * to reduce database load while maintaining accurate last activity tracking.
   */
  async updateLastActivity(sessionId: string): Promise<void> {
    try {
      const now = new Date();

      // `updated_at` is maintained by drizzle's `$onUpdate`, so it is not set
      // by hand here.
      await getDb()
        .update(sessions)
        .set({ lastActiveAt: now })
        .where(and(eq(sessions.sessionId, sessionId), eq(sessions.isActive, true)));

      const cached = sessionCache.get(sessionId);
      if (cached) {
        cached.lastActiveAt = now;
        sessionCache.set(sessionId, cached);
      }
    } catch (error) {
      // Best effort: a read-only database (a cutover's freeze) skips the stamp.
      if (isDatabaseReadOnlyError(error)) {
        logger.warn('[SessionService] Last activity not recorded: the database is read-only');
        sessionCache.clearPendingLastActive(sessionId);
        return;
      }
      logger.error(
        '[SessionService] Failed to update last activity',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'updateLastActivity',
          sessionId,
        },
      );
      sessionCache.clearPendingLastActive(sessionId);
    }
  }

  /**
   * Create a new session for a user
   *
   * Optimized for high-scale usage:
   * - Reuses existing active sessions on the same device to reduce session proliferation
   * - Automatically caches new sessions for fast subsequent lookups
   * - Handles device fingerprinting and registration
   *
   * @param userId - The user ID to create session for
   * @param req - Express request object for extracting device info
   * @param options - Session creation options (deviceName, deviceFingerprint)
   * @returns The created or reused session
   * @throws Error if session creation fails
   */
  async createSession(
    userId: string,
    req: Request,
    options: SessionCreateOptions = {},
  ): Promise<CachedSession> {
    // Agent provenance is rechecked under the same lock as the write. A
    // revoker cannot pass a key check and race a new session into existence.
    if (options.authMethod && !options.executor) {
      const committed = await getDb().transaction((executor) =>
        this.createSession(userId, req, { ...options, executor }),
      );
      sessionCache.set(committed.sessionId, committed);
      return committed;
    }
    const db = options.executor ?? getDb();
    try {
      if (options.authMethod) {
        const actorId = options.operatedByUserId ?? userId;
        if (options.authMethod.authMethodOwnerId !== actorId)
          throw new Error('Invalid autonomous signer');
        await db.select({ id: users.id }).from(users).where(eq(users.id, actorId)).for('share');
        await db
          .select({ id: userAuthMethods.id })
          .from(userAuthMethods)
          .where(eq(userAuthMethods.id, options.authMethod.authMethodId))
          .for('update');
        if (!(await readLiveAgentKey(options.authMethod, db)))
          throw new Error('Autonomous credential revoked');
      }
      const {
        deviceName,
        deviceFingerprint,
        stableDeviceKey,
        deviceId: explicitDeviceId,
        operatedByUserId,
        application,
        deviceContext,
      } = options;
      // For a server-to-server session mint where the request itself carries no
      // stable client identity (UA = 'unknown', egress IP varies per call), the
      // UA/IP-derived deviceId would be random every time and sprawl a new
      // session per exchange. When a `stableDeviceKey` is supplied, derive a
      // deterministic deviceId from (userId, key) and feed it as the provided
      // deviceId so `extractDeviceInfo` skips the UA/IP derivation entirely —
      // one (user, key) then reuses a single session via the lookup below. The
      // callers are the untrusted-client OAuth exchange and the service account
      // switch; see `SessionCreateOptions` for the key each of them uses.
      // An explicit `deviceId` — e.g. the account-switch route threading the
      // operator's own central deviceId onto the minted managed-account
      // session — wins over the derived stable id, letting the caller stamp a
      // unified central device id verbatim. Precedence: deviceId > stableDeviceKey > UA/IP > random.
      // The origin-derived stable id (per (user, RP)). Kept SEPARATELY from the
      // attribution id below so we can still locate a LEGACY per-origin session
      // — one minted before deviceId unification, pinned to this synthetic
      // origin device — and MIGRATE it onto the caller's central device instead
      // of orphaning it (which sprawled one graveyard doc per historical mint).
      const originDeviceId = stableDeviceKey
        ? deriveServiceDeviceId(userId, stableDeviceKey)
        : undefined;
      const stableId = explicitDeviceId ?? originDeviceId;
      // Pass userId so the derived deviceId is scoped per-user — two users
      // behind the same NAT on the same Chrome no longer collide on the same
      // device-id (security review H1).
      let deviceInfo = extractDeviceInfo(req, stableId, deviceName, userId);

      // Mutual exclusion: when a `stableDeviceKey` is supplied, the derived
      // stable deviceId MUST win. Running the `deviceFingerprint` →
      // `registerDevice` override below would call `findExistingDeviceId` and
      // could silently replace the stable id with a fingerprint-matched one,
      // re-introducing the per-exchange session-sprawl this branch exists to
      // prevent. So we skip that path entirely on the stable-key branch. If a
      // future caller passes BOTH, `stableDeviceKey` takes precedence and the
      // `deviceFingerprint` is ignored (with a single dev warning).
      if (stableId) {
        if (deviceFingerprint) {
          logger.warn(
            '[SessionService] deviceFingerprint ignored because stableDeviceKey was provided; stable deviceId wins',
            {
              component: 'SessionService',
              method: 'createSession',
              userId,
            },
          );
        }
      } else if (deviceFingerprint) {
        // Real device-login path (no stableDeviceKey) — unchanged.
        // Pass userId to optimize device lookup - reduces Session collection scan.
        deviceInfo = await registerDevice(
          deviceInfo,
          generateDeviceFingerprint(deviceFingerprint),
          userId,
        );
      }

      // Check if this is a new device for this user (no previous sessions on this device)
      const priorOnDevice = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.userId, userId), eq(sessions.deviceId, deviceInfo.deviceId)))
        .limit(1);
      const isNewDevice = priorOnDevice.length === 0;

      // Reuse an existing active session. Prefer one already attributed to the
      // caller's (central) device; fall back to a LEGACY per-origin session so a
      // pre-unification session HOPS onto the central device (below) instead of
      // orphaning. Once migrated it's found by the primary lookup on subsequent
      // mints — the fallback can't re-sprawl.
      const reusableOn = async (candidateDeviceId: string) => {
        const [row] = await db
          .select(SESSION_COLUMNS)
          .from(sessions)
          .where(
            and(
              eq(sessions.userId, userId),
              eq(sessions.deviceId, candidateDeviceId),
              eq(sessions.isActive, true),
              options.authMethod
                ? eq(sessions.authMethodId, options.authMethod.authMethodId)
                : isNull(sessions.authMethodId),
              gt(sessions.expiresAt, new Date()),
              // A DELEGATED mint may only reuse a session belonging to the SAME
              // operator. One device can legitimately hold two people who both
              // act as the same organization (issue #937, ADR 0001), and without
              // this the second one silently takes over the first one's session
              // row: `operated_by_user_id` is rewritten below, so the audit actor
              // changes underneath a live session and removing either person
              // revokes the other's access.
              //
              // The reverse is deliberately NOT tightened. A mint with no
              // operator reuses whatever is there, including a delegated row,
              // because the alternative — minting a second, operator-less session
              // for a managed account — would create exactly the unbounded org
              // session the `account:act_as` re-check exists to prevent.
              ...(operatedByUserId ? [eq(sessions.operatedByUserId, operatedByUserId)] : []),
              // An APPLICATION-bound mint may only reuse a session already
              // bound to that same application (issue #937, Phase 6). Without
              // this, an OAuth exchange on the user's central device finds the
              // device's ordinary first-party session and hands the client a
              // token for it — the third party would literally receive the
              // shared device session, and renaming the row `"<App> OAuth"` is
              // all that would record it happened.
              //
              // The reverse is deliberately NOT tightened: an unbound mint may
              // still reuse whatever is there. An untrusted client's session
              // lives on its own derived deviceId (see the OAuth exchange), so
              // an unbound mint on the central device never reaches one, and
              // adding the symmetric predicate would only mint spare rows.
              ...(application ? [eq(sessions.applicationId, application.applicationId)] : []),
            ),
          )
          .limit(1);
        return row;
      };

      let existingSession = options.freshSession
        ? undefined
        : await reusableOn(deviceInfo.deviceId);

      if (
        !existingSession &&
        !options.freshSession &&
        originDeviceId &&
        originDeviceId !== deviceInfo.deviceId
      ) {
        existingSession = await reusableOn(originDeviceId);
      }

      if (existingSession) {
        const sessionId = existingSession.sessionId;
        const expiresAt = new Date(Date.now() + SESSION_EXPIRES_IN);
        const now = new Date();
        // The binding this reuse leaves the session with: the caller's value
        // for each half it supplied, the reused row's existing value for every
        // half it said nothing about. Computed ONCE and fed to BOTH the mint
        // below and the row update, because a mint that says nothing about a
        // binding is not asserting NULL — it is saying nothing, and the row
        // remains the authority.
        //
        // The two drifting apart is not a degraded session but a dead one:
        // `checkAccessTokenBinding` refuses a token against its own row on
        // every later request (`device_session_mismatch`, `actor_mismatch`,
        // `client_mismatch`). The reaching caller is the device-flow approve
        // route, `POST /auth/session/authorize-code/:authorizeCode`, which passes a
        // deviceId and a label and nothing else onto a device whose own
        // session the login lane bound to a device context afterwards
        // (`deviceSessionService.bindSessionToContext`).
        const reusedBinding: SessionBinding = {
          authMethodId: options.authMethod?.authMethodId ?? existingSession.authMethodId,
          authMethodOwnerId:
            options.authMethod?.authMethodOwnerId ?? existingSession.authMethodOwnerId,
          operatedByUserId: operatedByUserId ?? existingSession.operatedByUserId,
          applicationId: application ? application.applicationId : existingSession.applicationId,
          clientId: application ? application.clientId : existingSession.clientId,
          // Re-applied from the grant whenever one is supplied, because a later
          // grant can widen or narrow what the client was given — a supplied
          // value REPLACES the row's, it never merges with it.
          scopes: application ? application.scopes : existingSession.scopes,
          deviceSessionId: deviceContext
            ? deviceContext.deviceSessionId
            : existingSession.deviceSessionId,
          deviceContextId: deviceContext
            ? deviceContext.deviceContextId
            : existingSession.deviceContextId,
        };

        // Tokens are re-minted with the ATTRIBUTION deviceId (the explicit
        // central id when supplied), so the reused access token's `deviceId`
        // claim addresses the caller's real device — the room the client's
        // SessionClient joins and where cross-domain broadcasts land.
        const { accessToken, refreshToken } = generateSessionTokens(
          tokenBindingFromRow({ sessionId, userId, ...reusedBinding }, deviceInfo.deviceId),
        );

        // Migrate a reused session onto the caller's central device when an
        // explicit deviceId was supplied and the reused session still sits on a
        // different (legacy per-origin) device. Without this the session — and
        // thus the RP's socket room + DeviceSession doc — stays pinned to a
        // stale synthetic device and never receives the real device's
        // cross-domain broadcasts. No explicit deviceId ⇒ no hop (UA/IP/random
        // fallbacks must never move a session).
        const previousDeviceId = existingSession.deviceId;
        const migrateToDeviceId =
          explicitDeviceId && previousDeviceId !== explicitDeviceId ? explicitDeviceId : null;

        const [updated] = await db
          .update(sessions)
          .set({
            accessToken,
            refreshToken,
            // A reuse re-mint REPLACES the refresh token, so it owes the same
            // grace record a rotation does. Whoever read this session before the
            // re-mint still holds the replaced token — including another task's
            // `sessionCache`, whose local tier no invalidation from here reaches
            // — and without these two columns that holder is dead instantly
            // rather than for the 30s `TOKEN_ROTATION_GRACE_PERIOD_MS` window
            // `refreshTokens` grants its own callers.
            previousRefreshToken: existingSession.refreshToken,
            tokenRotatedAt: now,
            expiresAt,
            lastRefresh: now,
            ...(migrateToDeviceId ? { deviceId: migrateToDeviceId } : {}),
            lastActiveAt: now,
            deviceName: deviceName || existingSession.deviceName,
            userAgent: deviceInfo.userAgent,
            // The token minted just above asserts exactly these, so the row is
            // written from the SAME expression rather than a second one that
            // can disagree with it. Unconditional on purpose: a conditional
            // write is what let the token assert NULL while the row kept its
            // value. Where the caller supplied nothing these re-write the
            // value the row already held, which is a no-op by construction.
            ...reusedBinding,
          })
          .where(eq(sessions.id, existingSession.id))
          .returning(SESSION_COLUMNS);

        if (updated) {
          if (!options.executor) sessionCache.set(sessionId, updated);
          if (migrateToDeviceId && !options.executor) {
            logger.info('[SessionService] Migrated reused session onto caller device', {
              component: 'SessionService',
              method: 'createSession',
              userId,
              sessionId: sessionId.substring(0, 8),
              fromDeviceId: previousDeviceId.substring(0, 8),
              toDeviceId: migrateToDeviceId.substring(0, 8),
            });
            // Best-effort: drop this account's entry from the OLD device doc so
            // the graveyard doc stops advertising a live-looking account. The
            // migrated session is preserved (it now lives on the caller's
            // device); detach only deactivates a DIFFERENT stale session the old
            // doc referenced. Never fail the mint on cleanup errors.
            try {
              // The detach advances the OLD device's `revision`, so it has to be
              // announced: without this the clients still listening on that
              // device room hold a revision the server has moved past, with no
              // event that would ever tell them to re-fetch.
              const detached = await deviceSessionService.detachMigratedAccount(
                previousDeviceId,
                userId,
                sessionId,
              );
              if (detached) broadcastDeviceState(detached);
            } catch (error) {
              logger.warn(
                '[SessionService] Failed to detach migrated account from old device doc',
                {
                  component: 'SessionService',
                  method: 'createSession',
                  userId,
                  fromDeviceId: previousDeviceId.substring(0, 8),
                  error: error instanceof Error ? error.message : String(error),
                },
              );
            }
          }
          return updated;
        }
      }

      const sessionId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + SESSION_EXPIRES_IN);
      const now = new Date();
      // A fresh session has no prior binding to preserve, so the caller's
      // options ARE the binding — but it goes through one expression per field
      // for the same reason the reuse branch does: the mint and the row are
      // written from the SAME value, never from two copies of it.
      //
      // NULL, not a placeholder: NULL means "not one application's session",
      // "not a delegated session" and "no device context yet" — all first-class
      // states, not missing data, and the `account:act_as` re-check keys off
      // the operator being NULL.
      const newBinding: SessionBinding = {
        authMethodId: options.authMethod?.authMethodId ?? null,
        authMethodOwnerId: options.authMethod?.authMethodOwnerId ?? null,
        operatedByUserId: operatedByUserId || null,
        applicationId: application?.applicationId ?? null,
        clientId: application?.clientId ?? null,
        scopes: application?.scopes ?? [],
        deviceSessionId: deviceContext?.deviceSessionId ?? null,
        deviceContextId: deviceContext?.deviceContextId ?? null,
      };
      const { accessToken, refreshToken } = generateSessionTokens(
        tokenBindingFromRow({ sessionId, userId, ...newBinding }, deviceInfo.deviceId),
      );

      // The eight `deviceInfo` fields are real columns (see the table in
      // `db/schema/sessions.ts`).
      const [session] = await db
        .insert(sessions)
        .values({
          sessionId,
          userId,
          deviceId: deviceInfo.deviceId,
          deviceName: deviceInfo.deviceName,
          deviceType: deviceInfo.deviceType,
          platform: deviceInfo.platform,
          browser: deviceInfo.browser,
          os: deviceInfo.os,
          userAgent: deviceInfo.userAgent,
          deviceFingerprint: deviceInfo.fingerprint,
          lastActiveAt: now,
          accessToken,
          refreshToken,
          ...newBinding,
          isActive: true,
          expiresAt,
          lastRefresh: now,
        })
        .returning(SESSION_COLUMNS);

      if (!options.executor) sessionCache.set(sessionId, session);

      // Log security event for new device (only if this is the first session on this device)
      if (isNewDevice && !options.executor) {
        try {
          await securityActivityService.logDeviceAdded(
            userId,
            deviceInfo.deviceId,
            deviceInfo.deviceName || 'Unknown Device',
            req,
          );
        } catch (error) {
          // Don't fail session creation if logging fails
          logger.error('Failed to log security event for device added:', error);
        }
      }

      return session;
    } catch (error) {
      logger.error(
        '[SessionService] Failed to create session',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'createSession',
          userId,
        },
      );
      throw error;
    }
  }

  /**
   * Refresh session tokens
   *
   * Security-optimized: Always bypasses cache to ensure fresh token validation.
   * Invalidates old cache entry and caches new tokens after successful refresh.
   *
   * @param refreshToken - The refresh token to validate and use for token refresh
   * @returns New access and refresh tokens with session, or null if refresh fails
   */
  async refreshTokens(refreshToken: string): Promise<SessionRefreshResult | null> {
    try {
      const validationResult = validateRefreshToken(refreshToken);
      if (!validationResult.valid || !validationResult.payload?.sessionId) {
        return null;
      }

      const payload = validationResult.payload;
      const sessionId = payload.sessionId;

      // First, try matching the current refresh token (fast path)
      const [session] = await getDb()
        .select(SESSION_COLUMNS)
        .from(sessions)
        .where(
          and(
            eq(sessions.sessionId, sessionId),
            eq(sessions.refreshToken, refreshToken),
            eq(sessions.isActive, true),
            gt(sessions.expiresAt, new Date()),
          ),
        )
        .limit(1);

      // If no match on current token, check if this is a recently-rotated token (grace period).
      // This handles the multi-tab race condition: Tab A rotates the token, Tab B still holds
      // the old token. If within the grace period, return the already-rotated tokens.
      if (!session) {
        const now = new Date();
        const graceWindowStart = new Date(now.getTime() - TOKEN_ROTATION_GRACE_PERIOD_MS);

        // Serves the partial index on (previous_refresh_token, token_rotated_at).
        const [graceSession] = await getDb()
          .select(SESSION_COLUMNS)
          .from(sessions)
          .where(
            and(
              eq(sessions.sessionId, sessionId),
              eq(sessions.previousRefreshToken, refreshToken),
              gte(sessions.tokenRotatedAt, graceWindowStart),
              eq(sessions.isActive, true),
              gt(sessions.expiresAt, now),
            ),
          )
          .limit(1);

        if (graceSession) {
          // A managed-account session must re-prove operator act_as on EVERY
          // refresh — even the grace path — so a revoked operator can never
          // ride a refresh. `force` bypasses the validate-path throttle.
          if (!(await this.ensureManagedSessionAuthorized(graceSession, { force: true }))) {
            return null;
          }

          // Another tab already rotated. Return the current (already-rotated) tokens
          // without generating new ones, making this idempotent within the grace window.
          logger.info('[SessionService] Refresh token grace period used', {
            sessionId: sessionId.substring(0, 8),
          });

          sessionCache.invalidate(sessionId);
          sessionCache.set(sessionId, graceSession);

          return {
            accessToken: graceSession.accessToken,
            refreshToken: graceSession.refreshToken,
            session: graceSession,
          };
        }

        // No grace period match either -- token is truly invalid
        return null;
      }

      // A managed-account session must re-prove operator act_as on every refresh
      // (revoked membership → kill the session, never refresh independently).
      if (!(await this.ensureManagedSessionAuthorized(session, { force: true }))) {
        return null;
      }

      // Standard rotation: generate new tokens and store the old one for grace period
      const now = new Date();
      // The rotation re-mints from the ROW's binding, not from the presented
      // token's claims: a v1 refresh token carries none of them, and this is
      // precisely how a session in the migration window graduates to v2.
      const { accessToken: newAccessToken, refreshToken: newRefreshToken } = generateSessionTokens({
        ...tokenBindingOf(session),
        deviceId: payload.deviceId || session.deviceId,
      });

      // ONE conditional update, and the condition is what makes the rotation
      // single-use: it still requires the presented `refresh_token` to be the
      // current one, so two tabs racing the same token cannot both rotate — the
      // loser matches nothing and falls to the grace path on its next attempt.
      const [rotated] = await getDb()
        .update(sessions)
        .set({
          previousRefreshToken: session.refreshToken,
          tokenRotatedAt: now,
          accessToken: newAccessToken,
          refreshToken: newRefreshToken,
          lastRefresh: now,
          lastActiveAt: now,
          // Sliding (idle) session window: a successful rotation is a USE of the
          // session, so push the absolute expiry forward. In the zero-cookie
          // device-first model the durable credential is the never-expiring
          // deviceSecret; `expiresAt` must therefore be an IDLE timeout (a
          // session dies only after SESSION_EXPIRES_IN of NO use), not a hard
          // absolute cap measured from the last interactive sign-in. Renewed
          // here alongside the token rotation so it is a single write.
          expiresAt: new Date(now.getTime() + SESSION_EXPIRES_IN),
        })
        .where(and(eq(sessions.id, session.id), eq(sessions.refreshToken, session.refreshToken)))
        .returning(SESSION_COLUMNS);

      if (!rotated) {
        // A concurrent rotation won. Never hand back a token pair this call did
        // not actually persist.
        return null;
      }

      sessionCache.invalidate(sessionId);
      sessionCache.set(sessionId, rotated);

      return {
        accessToken: newAccessToken,
        refreshToken: newRefreshToken,
        session: rotated,
      };
    } catch (error) {
      // The database's read-only freeze is not a dead session: `null` here
      // reaches the client as a 401 (`no_active_session` on the mint), which
      // the SDK takes as signed out. Thrown, it is a 503 with Retry-After.
      if (isDatabaseReadOnlyError(error)) throw new DatabaseReadOnlyError();
      logger.error(
        '[SessionService] Failed to refresh tokens',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'refreshTokens',
        },
      );
      return null;
    }
  }

  /**
   * Deactivate a session
   *
   * Consistent error handling: Returns false on error (non-throwing pattern)
   * for operations that should gracefully degrade.
   *
   * @param sessionId - The session ID to deactivate
   * @returns true if session was deactivated, false otherwise
   */
  async deactivateSession(
    sessionId: string,
    options?: SessionDeactivationOptions,
  ): Promise<boolean> {
    if (options?.expectedXmin !== undefined && !/^[0-9]+$/.test(options.expectedXmin)) {
      throw new Error('SESSION_DEACTIVATION_CAS_INVALID');
    }
    try {
      // `deactivate` never DELETES — only the expiry sweep removes a row, which
      // is what keeps every `session_id` reference from another table
      // lifecycle-independent.
      const predicate = and(
        eq(sessions.sessionId, sessionId),
        ...(options?.expectedXmin !== undefined ? [sql`xmin::text = ${options.expectedXmin}`] : []),
        ...(options?.reachableFrom
          ? [
              or(
                eq(sessions.deviceId, options.reachableFrom.deviceId),
                sessionActorScope(
                  options.reachableFrom.subjectId,
                  options.reachableFrom.principalId,
                ),
              ),
            ]
          : []),
      );
      const deactivated = options?.reachableFrom
        ? await withLockedActingSession(options.reachableFrom, (tx) =>
            deactivateSessionRows(tx, predicate),
          )
        : await deactivateSessionRows(getDb(), predicate);

      if (options?.expectedXmin !== undefined && deactivated.length !== 1) {
        throw new Error('SESSION_DEACTIVATION_CAS_MISMATCH');
      }

      // Every cache, on every task and every Oxy backend (also when the row was
      // already inactive: this task's tier may still hold it).
      sessionCache.invalidate(sessionId);
      announceSessionRevocations(deactivated);
      managedSessionRecheckAt.delete(sessionId);

      logger.info('[SessionService] Deactivated session', { sessionId: sessionId.substring(0, 8) });
      return deactivated.length > 0;
    } catch (error) {
      logger.error(
        '[SessionService] Failed to deactivate session',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'deactivateSession',
          sessionId,
        },
      );
      // Administrative CAS must never confuse an unsuccessful write with retirement.
      // Ordinary callers retain their existing non-throwing contract.
      if (options?.expectedXmin !== undefined || options?.reachableFrom) throw error;
      // Return false on error for graceful degradation - consistent with other non-critical operations
      return false;
    }
  }

  /**
   * Deactivate all sessions for a user
   *
   * Consistent error handling: Returns 0 on error (non-throwing pattern)
   * for operations that should gracefully degrade.
   *
   * @param userId - The user ID whose sessions should be deactivated
   * @param excludeSessionId - Optional session ID to exclude from deactivation
   * @returns Number of sessions deactivated (0 on error)
   */
  async deactivateAllUserSessions(userId: string, excludeSessionId?: string): Promise<number> {
    try {
      const deactivated = await deactivateSessionRows(
        getDb(),
        and(
          eq(sessions.userId, userId),
          ...(excludeSessionId ? [ne(sessions.sessionId, excludeSessionId)] : []),
        ),
      );

      // Every cached session of this user, on every task and every Oxy backend.
      announceUserSessionsRevoked(userId);

      logger.info('[SessionService] Deactivated sessions for user', {
        count: deactivated.length,
        userId,
      });
      return deactivated.length;
    } catch (error) {
      logger.error(
        '[SessionService] Failed to deactivate all user sessions',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'deactivateAllUserSessions',
          userId,
        },
      );
      // Return 0 on error for graceful degradation - consistent error handling pattern
      return 0;
    }
  }

  /** Revoke the live sessions of one principal acting as one subject. */
  async deactivateActorSessions(acting: SessionReachability) {
    const revoked = await withLockedActingSession(acting, (tx) =>
      deactivateSessionRows(
        tx,
        and(
          sessionActorScope(acting.subjectId, acting.principalId),
          ne(sessions.sessionId, acting.sessionId),
          gt(sessions.expiresAt, new Date()),
        ),
      ),
    );
    announceSessionRevocations(revoked);
    for (const row of revoked) managedSessionRecheckAt.delete(row.sessionId);
    return revoked;
  }

  /** Revoke this principal's sessions for the subject on a remote device. */
  async deactivateActorSessionsOnDevice(acting: SessionReachability, deviceId: string) {
    const revoked = await withLockedActingSession(acting, (tx) =>
      deactivateSessionRows(
        tx,
        and(
          sessionActorScope(acting.subjectId, acting.principalId),
          eq(sessions.deviceId, deviceId),
          gt(sessions.expiresAt, new Date()),
        ),
      ),
    );
    announceSessionRevocations(revoked);
    for (const row of revoked) managedSessionRecheckAt.delete(row.sessionId);
    return revoked;
  }

  async deactivateDeviceSessions(acting: SessionReachability): Promise<number> {
    const revoked = await withLockedActingSession(acting, (tx) =>
      deactivateSessionRows(tx, eq(sessions.deviceId, acting.deviceId)),
    );
    announceSessionRevocations(revoked);
    for (const row of revoked) managedSessionRecheckAt.delete(row.sessionId);
    return revoked.length;
  }

  async withActingSession<T>(
    acting: SessionReachability,
    read: (tx: DatabaseOrTransaction) => Promise<T>,
  ): Promise<T> {
    return withLockedActingSession(acting, read);
  }

  /**
   * Get all active sessions for a user
   *
   * Consistent error handling: Returns empty array on error (non-throwing pattern)
   * for operations that should gracefully degrade.
   *
   * @param userId - The user ID to get sessions for
   * @returns Array of active sessions (empty array on error)
   */
  async getUserActiveSessions(
    userId: string,
    principalId?: string,
    deviceId?: string,
    executor?: DatabaseOrTransaction,
  ): Promise<CachedSession[]> {
    try {
      if (deviceId !== undefined && (!principalId || !deviceId)) {
        throw new Error('Session listing scope is required');
      }
      const principalScope =
        principalId !== undefined ? sessionActorScope(userId, principalId) : undefined;
      const allowed =
        deviceId !== undefined
          ? or(principalScope, eq(sessions.deviceId, deviceId))
          : principalScope;
      // Serves the (user_id, is_active, expires_at) index.
      return await (executor ?? getDb())
        .select(SESSION_COLUMNS)
        .from(sessions)
        .where(
          and(
            eq(sessions.userId, userId),
            ...(allowed ? [allowed] : []),
            eq(sessions.isActive, true),
            gt(sessions.expiresAt, new Date()),
          ),
        )
        .orderBy(
          desc(sessions.lastActiveAt), // Most recent first
          asc(sessions.sessionId), // Secondary sort for stability
        );
    } catch (error) {
      logger.error(
        '[SessionService] Failed to get user active sessions',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'getUserActiveSessions',
          userId,
        },
      );
      if (executor) throw error;
      // Return empty array on error for graceful degradation - consistent error handling pattern
      return [];
    }
  }

  /**
   * Validate session and get user by sessionId (for direct sessionId lookups)
   *
   * Consistent error handling: Returns null on error (non-throwing pattern)
   * for operations that should gracefully degrade.
   *
   * @param sessionId - The session ID to validate
   * @param populateUser - Whether to populate user data (default: true)
   * @returns Session and optional user, or null if not found or error
   */
  async validateSessionById(
    sessionId: string,
    populateUser = true,
    options: { useCache?: boolean; throwOnError?: boolean } = {},
  ): Promise<{ session: CachedSession; user?: AccountDocument } | null> {
    // `useCache: false` is for authority decisions that must observe a sign-out
    // or revocation made on another task inside the cache TTL (ADR 0025).
    const useCache = options.useCache ?? true;
    try {
      if (populateUser) {
        const result = await this.getSessionWithUser(sessionId, {
          useCache,
          throwOnError: options.throwOnError,
        });
        if (
          result &&
          !(await this.ensureManagedSessionAuthorized(result.session, {
            force: !useCache,
            throwOnError: options.throwOnError,
          }))
        ) {
          return null;
        }
        return result;
      }

      const session = await this.getSession(sessionId, useCache, {
        throwOnError: options.throwOnError,
      });
      if (!session) {
        return null;
      }

      // Bind managed-account sessions to the operator's act_as membership here too.
      if (
        !(await this.ensureManagedSessionAuthorized(session, {
          force: !useCache,
          throwOnError: options.throwOnError,
        }))
      ) {
        return null;
      }

      return { session };
    } catch (error) {
      // The database's read-only freeze is not a dead session: `null` here
      // reaches the client as a 401 (`no_active_session` on the mint), which
      // the SDK takes as signed out. Thrown, it is a 503 with Retry-After.
      if (isDatabaseReadOnlyError(error)) throw new DatabaseReadOnlyError();
      logger.error(
        '[SessionService] Failed to validate session by ID',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'validateSessionById',
          sessionId,
        },
      );
      if (options.throwOnError) throw new ServiceUnavailableError('Session authority unavailable');
      // Return null on error for graceful degradation - consistent error handling pattern
      return null;
    }
  }

  /**
   * Get access token by session ID (with auto-refresh if expired)
   *
   * Consistent error handling: Returns null on error (non-throwing pattern)
   * for operations that should gracefully degrade.
   *
   * @param sessionId - The session ID to get access token for
   * @returns Access token and expiration date, or null if not found or error
   */
  async getAccessToken(
    sessionId: string,
  ): Promise<{ accessToken: string; expiresAt: Date } | null> {
    try {
      // The ROW, never a cached copy — the same rule `refreshTokens` states for
      // itself, and for the same reason: this is the seam that hands out a
      // CREDENTIAL, so it may only ever serve what the row currently says.
      //
      // `sessionCache` checks its per-process local tier BEFORE Redis and holds
      // an entry for its 5-minute TTL, so a Redis `invalidate` from another ECS
      // task does not reach it. A cached copy of a session another task has
      // since re-minted therefore carries a superseded token PAIR: the access
      // token no longer describes the row, and the refresh token it would fall
      // back to has been out of the 30s rotation grace for most of those five
      // minutes — so the fallback resolves to nothing and a valid session mints
      // no token at all. That is the `invalid_grant` on `POST
      // /auth/session/claim`; it "healed" on its own only when the entry aged
      // out. Two callers reach here, both mint paths (the device-flow claim and
      // the per-account device token), so this costs one indexed read per mint.
      const session = await this.getSession(sessionId, false);
      if (!session) {
        return null;
      }

      // A managed-account session re-proves the operator's `account:act_as`
      // HERE too, and with `force` — a mint is rarer than a request, so it
      // never rides the validate path's throttle.
      //
      // This branch used to be reached only BY ACCIDENT. `POST
      // /auth/session/claim` carries no auth middleware and mints straight off
      // `getAccessToken`, and the only reason a revoked operator was refused
      // there is that the stored token disagreed with its row (`actor_mismatch`,
      // the very defect above), which pushed the claim into `refreshTokens` —
      // where the check lives. Making the token agree with the row removes that
      // accident, so the check has to be stated at the seam that hands out the
      // credential. Free for an ordinary session: no `operated_by_user_id`
      // returns true before any lookup.
      if (!(await this.ensureManagedSessionAuthorized(session, { force: true }))) {
        return null;
      }

      // The stored token no longer describes its row — a v1 token minted before
      // this session was bound, or one minted before `bindSessionToContext`
      // wrote the device context on the login lane. Rotating is what upgrades
      // it; handing it back would keep the session on v1 forever, since this
      // branch is the one an unexpired session takes on every mint.
      if (!storedTokenMatchesBinding(session)) {
        const rebound = await this.refreshTokens(session.refreshToken);
        if (!rebound) {
          return null;
        }
        return {
          accessToken: rebound.accessToken,
          expiresAt: rebound.session.expiresAt,
        };
      }

      // Check if access token is expired
      try {
        const decoded = jwt.verify(
          session.accessToken,
          process.env.ACCESS_TOKEN_SECRET!,
        ) as jwt.JwtPayload;
        const currentTime = Math.floor(Date.now() / 1000);

        if (decoded.exp && decoded.exp - currentTime < MINT_ROTATES_WITHIN_SECONDS) {
          // Token expired or about to (see MINT_ROTATES_WITHIN_SECONDS): rotate
          const refreshResult = await this.refreshTokens(session.refreshToken);
          if (!refreshResult) {
            return null;
          }

          return {
            accessToken: refreshResult.accessToken,
            expiresAt: refreshResult.session.expiresAt,
          };
        }
      } catch (_tokenError) {
        // Token invalid, try to refresh
        const refreshResult = await this.refreshTokens(session.refreshToken);
        if (!refreshResult) {
          return null;
        }

        return {
          accessToken: refreshResult.accessToken,
          expiresAt: refreshResult.session.expiresAt,
        };
      }

      // Sliding (idle) session window — mint-path chokepoint.
      //
      // Reaching here means the stored access token is still valid, so we hand
      // it back WITHOUT rotating. This is the ONE seam where a session is
      // successfully used to issue a token without going through
      // `refreshTokens` (both getAccessToken's expired/invalid branches above
      // delegate to it, and it slides the window itself). Sliding exactly here
      // — and nowhere higher up the mint path (resolveActiveToken / the route
      // handler) — means every successful mint advances the window EXACTLY once
      // with no double-write: the no-rotation reads slide here, the rotations
      // slide in refreshTokens. A truly idle session (no mint/refresh for
      // SESSION_EXPIRES_IN) is never renewed and still expires via the TTL index.
      //
      // Best-effort: a transient failure to persist the slide must NOT break an
      // otherwise-valid mint — fall through and return the still-valid token.
      try {
        const slidExpiresAt = new Date(Date.now() + SESSION_EXPIRES_IN);
        await getDb()
          .update(sessions)
          .set({ expiresAt: slidExpiresAt })
          .where(and(eq(sessions.sessionId, sessionId), eq(sessions.isActive, true)));
        session.expiresAt = slidExpiresAt;
        sessionCache.set(sessionId, session);
      } catch (slideError) {
        logger.warn('[SessionService] Failed to slide session expiry on token mint', {
          component: 'SessionService',
          method: 'getAccessToken',
          sessionId,
          error: slideError instanceof Error ? slideError.message : String(slideError),
        });
      }

      return {
        accessToken: session.accessToken,
        expiresAt: session.expiresAt,
      };
    } catch (error) {
      // The database's read-only freeze is not a dead session: `null` here
      // reaches the client as a 401 (`no_active_session` on the mint), which
      // the SDK takes as signed out. Thrown, it is a 503 with Retry-After.
      if (isDatabaseReadOnlyError(error)) throw new DatabaseReadOnlyError();
      logger.error(
        '[SessionService] Failed to get access token',
        error instanceof Error ? error : new Error(String(error)),
        {
          component: 'SessionService',
          method: 'getAccessToken',
          sessionId,
        },
      );
      // Return null on error for graceful degradation - consistent error handling pattern
      return null;
    }
  }
}

// Export singleton instance
const sessionService = new SessionService();
export default sessionService;
