import { hasBoundedServiceTokenLifetime } from './serviceTokenLifetime';
/**
 * The Express and Socket.IO middleware `OxyServer` mounts
 * (`server.middleware.auth()`, `.socket()`, `.service()`, `.requireScope()`,
 * `.requireAppPermission()`, `.requireAccountAccess()`,
 * `.requireApplicationAccess()`),
 * and the Ed25519 service-token and account-event verification they share.
 *
 * Node only; reachable solely from `@oxy.so/core/server`.
 */
import type { AppProfileField } from '@oxy.so/contracts';
import type { OxyRequestUser } from './auth';
import {
  appPermissionErrorBody,
  appPermissionErrorStatus,
  assertApplicationPermissionKey,
  OxyAppPermissionError,
  type AppPermissionsOptions,
  type AppPermissionsRequest,
  type OxyAppPermissions,
  type RequireAppPermissionOptions,
} from './appPermissions';
import {
  accessErrorStatus,
  authorityErrorBody,
  OxyAccessError,
  type OxyAccessDenyStatus,
} from './callerAuthority';
import type { CallerAccessOptions, OxyAccountAccess, OxyApplicationAccess } from './callerAccess';
import {
  accountActorChainSchema,
  firstPartyCommerceSchema,
  type AccountActorChain,
  type FirstPartyCommerce,
  type SupervisedAction,
  type ServiceIntrospection,
} from '@oxy.so/contracts';
import { jwtDecode } from 'jwt-decode';
import type { ApiError, User } from '../models/interfaces';
import { loadNodeCrypto } from '@oxy.so/protocol';
import { logger } from '../logger';
import { toOxyApiError } from '../OxyServices.errors';
import { extractErrorStatus } from '../utils/errorUtils';
import {
  OXY_SERVICE_ENVIRONMENTS,
  type OxyServiceEnvironment,
} from '../utils/oxyServiceEnvironment';

interface JwtPayload {
  exp?: number;
  userId?: string;
  id?: string;
  sessionId?: string;
  type?: string;
  appId?: string;
  credentialId?: string;
  ownerAccountId?: string;
  appName?: string;
  scopes?: string[];
  tier?: string;
  aud?: string | string[];
  iss?: string;
  environment?: string;
  nbf?: number;
  [key: string]: unknown;
}

/**
 * Live account attribution from Oxy's service-acting-as endpoint. First-party
 * workloads present requester session/task proof and receive authority without
 * scopes. External callers require a live OAuth delegation grant; its scope list
 * intersects the external token. Neither lane accepts a user-id header as proof.
 * Positive own responses are never cached, so task cancellation is immediate.
 */
export interface ServiceActingAsVerification {
  authority?: 'first_party' | 'external';
  /** Decimal durable generation, never lossy JS number. */
  epoch?: string;
  authorized: boolean;
  scopes?: string[];
  requesterContext?: string;
  /** The person an Oxy service acts for (ADR 0066); the account itself unless they operate it. */
  requesterId?: string;
}

/** The SET `events` member Oxy uses for an account deletion. */
export const OXY_ACCOUNT_DELETED_EVENT_URI = 'https://oxy.so/events/account.deleted';

/**
 * A verified account event from Oxy (OxyHQ/Mention#1169): a person deleted
 * their Oxy account and every relying application must erase what it holds
 * for them. Returned by `verifyAccountEvent` only after the signature, `typ`,
 * issuer and audience all check out.
 */
export interface OxyAccountEvent {
  /** The event id (`jti`). Stable across webhook retries and the pull feed: dedupe on it. */
  eventId: string;
  type: 'account.deleted';
  /** The deleted Oxy account. */
  userId: string;
  /**
   * The account's handle at deletion time, for relying parties that address
   * the person by handle (an ActivityPub actor URI). `null` when the account had
   * none, or when the token predates the field.
   */
  username: string | null;
  /** ISO-8601 time the deletion committed. */
  occurredAt: string;
  /** `true` when Oxy archived the row to keep financial records. Erase either way. */
  retained: boolean;
  /** The application the event was addressed to (`aud`). */
  applicationId: string;
  /** Seconds since the epoch the token was issued at (`iat`). */
  issuedAt: number;
}

/** The SET `events` member Oxy uses when the profile an application shows for a person changed. */
export const OXY_PROFILE_UPDATED_EVENT_URI = 'https://oxy.so/events/profile.updated';

/** The account event types a pull feed can carry (`types` option of `accountEvents.list`). */
export type OxyAccountEventType = 'account.deleted' | 'profile.updated';

/**
 * A verified `profile.updated` event: the profile THIS application shows for
 * `userId` changed in `fields` (an edit to the Oxy default that the application
 * displays, or to this application's own override). Re-read the profile
 * (`GET /app-profiles/self/users/:userId`, or the public profile) and refresh
 * what you cache.
 *
 * The event carries no values, no username and nothing about any other
 * application: an event addressed to one application never discloses where else
 * the person has a profile.
 */
export interface OxyProfileUpdatedEvent {
  /** The event id (`jti`). Stable across webhook retries and the pull feed: dedupe on it. */
  eventId: string;
  type: 'profile.updated';
  userId: string;
  /** The presentation fields whose effective value changed for this application. At least one. */
  fields: AppProfileField[];
  /** ISO-8601 time the change committed. */
  occurredAt: string;
  /** The application the event was addressed to (`aud`). */
  applicationId: string;
  /** Seconds since the epoch the token was issued at (`iat`). */
  issuedAt: number;
}

/** A verified `account.deleted` event, as returned by `verifyEvent` (same shape as {@link OxyAccountEvent}). */
export type OxyAccountDeletedEvent = OxyAccountEvent;

/** Every account event `verifyEvent` can return; discriminate on `type`. */
export type OxyAnyAccountEvent = OxyAccountDeletedEvent | OxyProfileUpdatedEvent;

/** A `profile.updated` entry of the pull feed, listed with `types` including `profile.updated`. */
export interface OxyProfileUpdatedFeedItem {
  eventId: string;
  type: 'profile.updated';
  userId: string;
  fields: AppProfileField[];
  occurredAt: string;
  /** The same signed token the webhook carries. Verify it with `verifyEvent`. */
  token: string;
}

/** A page of the pull feed asked with a `types` filter: either event type may appear. */
export interface OxyAccountEventTypedFeedPage {
  events: Array<OxyAccountEventFeedItem | OxyProfileUpdatedFeedItem>;
  nextCursor: string | null;
}

/**
 * `accountEvents.list`: without `types` (or with `['account.deleted']` alone) the
 * original page of deletions; with a `types` filter naming `profile.updated`,
 * the typed page whose items you discriminate on `type`.
 */
export interface OxyAccountEventsList {
  (options?: {
    after?: string;
    limit?: number;
    types?: undefined;
  }): Promise<OxyAccountEventFeedPage>;
  (options: {
    after?: string;
    limit?: number;
    types: readonly OxyAccountEventType[];
  }): Promise<OxyAccountEventTypedFeedPage>;
}

/** One entry of the account-event pull feed (`GET /account-events`). */
export interface OxyAccountEventFeedItem {
  eventId: string;
  type: 'account.deleted';
  userId: string;
  username: string | null;
  occurredAt: string;
  retained: boolean;
  /** The same signed token the webhook carries. Verify it with `verifyAccountEvent`. */
  token: string;
}

export interface OxyAccountEventFeedPage {
  events: OxyAccountEventFeedItem[];
  /** Pass back as `after` to continue; unchanged when the page is empty. */
  nextCursor: string | null;
}

export interface VerifyAccountEventOptions {
  /**
   * The application id the token must be addressed to. Defaults to the `appId`
   * of this client's configured service credential.
   */
  audience?: string;
  /** Defaults to `/.well-known/jwks.json` on this client's API origin. */
  jwksUrl?: string;
}

/** Why an account event token was refused. `message` never contains the token. */
export class OxyAccountEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OxyAccountEventError';
  }
}

/**
 * Service app metadata attached to requests authenticated with service tokens.
 *
 * Every field comes from the token's SIGNED payload and is populated only after
 * the signature, `iss`/`aud`/`type` binding and expiry all pass — so a verifier
 * holding this object can name the responsible principals without a lookup of
 * its own. Together with `credentialId` and `ownerAccountId` it is the canonical
 * attribution tuple of ADR 0007 minus the delegated user.
 *
 * External `scopes` are the effective scopes: the credential's own scopes intersected
 * with the owning application's grant at mint time (the API's `intersectScopes`
 * is the single authority for that intersection — nothing re-intersects here).
 * Route-level checks narrow external authority via `requireScope()`. Internal
 * workloads carry no scopes; their live identity and account context authorize them.
 *
 * A delegated end user is NOT a field of this type, and must never become one.
 * It lives in `req.serviceActingAs` / `req.userId`, is authorised per request,
 * and is attribution only.
 */
interface ServiceAppIdentity {
  appId: string;
  appName: string;
  /**
   * Classification only. Authority is a separate discriminant and is confirmed
   * live for first-party workloads; a header never proves a user's authority.
   * Resource authorization remains with the receiving service. A missing
   * claim reads as external.
   */
  tier: 'internal' | 'external';
  /** The credentialId of the specific service credential that minted this token. */
  credentialId: string;
  /**
   * The Oxy account that owns `appId` and is financially responsible for it.
   * The BILLING principal — never a user id, and never the delegated
   * `X-Oxy-User-Id` (ADR 0007).
   */
  ownerAccountId: string;
  /** Test/live isolation (F2.0): which `ApplicationCredential.environment` minted this token. */
  environment: OxyServiceEnvironment;
}

export type ServiceApp = ServiceAppIdentity &
  (
    | {
        authority: 'first_party';
        scopes?: never;
        /**
         * Where this application sells on Peable (oxy ADR 0076): its registry
         * `commerce` declaration, `{ merchant: 'oxy', app: '<scope>' }`, as Oxy's
         * live introspection of THIS request's workload answered it. Never read
         * from a header or a token claim. Absent when the application declares
         * none.
         */
        commerce?: FirstPartyCommerce;
      }
    | { authority?: 'external'; scopes: string[]; commerce?: never }
  );

/**
 * The commerce declaration in a live introspection answer: absent, a valid
 * first-party one, or `false` when it is malformed or rides on anything but a
 * live first-party principal (the request is then refused, never admitted
 * without it).
 */
function liveCommerce(live: ServiceIntrospection): FirstPartyCommerce | undefined | false {
  const value = (live as { commerce?: unknown }).commerce;
  if (value === undefined) return undefined;
  if (!live.active || live.authority !== 'first_party') return false;
  const parsed = firstPartyCommerceSchema.safeParse(value);
  return parsed.success ? parsed.data : false;
}

/**
 * Why a request's credential was refused, recorded on the request itself.
 *
 * The middleware answers a fixed, deliberately uninformative body to the
 * client; this is the other half of that trade. A refusal is ALWAYS observable
 * to the HOST: it is logged at `warn` with a stable `code`, handed to
 * `onRefusal`, and left on `req.oxyAuthRefusal` for the host's own logs.
 *
 * It exists because the opposite cost was measured: Oxy served
 * `{"keys":[]}` from `/.well-known/jwks.json` with no Ed25519 signing key
 * bound, every service token failed `Oxy service-token key set is unavailable`,
 * and on the OPTIONAL path that failure fell straight through to `next()`.
 * The host then answered its own generic 401 and logged nothing at all, so the
 * one fact that named the fault — an empty key set — existed nowhere. Hours.
 *
 * **Nothing here is ever sent to a client, and `reason` never contains the
 * token, a signature, a secret or a session id.** It carries the SDK's own
 * failure message (`kid` unknown, audience mismatch, key set unavailable) plus
 * the ids already considered safe to log elsewhere in this middleware.
 */
export interface OxyAuthRefusal {
  /** Stable, greppable code. Matches the `code` a non-optional refusal answers. */
  code: string;
  /** Which credential lane refused. */
  stage: 'token' | 'service-token' | 'session';
  /** Human-readable cause. Never a token, signature, secret or session id. */
  reason: string;
  /** The status a NON-optional mount would have answered with. */
  status: number;
  /**
   * `true` when the middleware was mounted with `optional: true`, so this
   * refusal did not produce a response — the request continued unauthenticated
   * and whatever the host does next (typically its own generic 401) is the
   * only thing the client sees.
   */
  optional: boolean;
}

/**
 * Expected JWT audience for tokens issued by the Oxy auth service.
 */
const OXY_JWT_AUDIENCE = 'oxy-api';
/**
 * Expected JWT issuer for tokens issued by the Oxy auth service.
 */
export const OXY_JWT_ISSUER = 'oxy-auth';

/**
 * Sentinel error classes for service-token verification. Using classes (not
 * message strings) makes the catch site below safe to extend: a new failure
 * mode added later cannot silently fall through to the generic 500 branch.
 */
class ServiceTokenStructureError extends Error {
  constructor(message = 'Service token has malformed structure') {
    super(message);
    this.name = 'ServiceTokenStructureError';
  }
}

class ServiceTokenSignatureError extends Error {
  constructor(message = 'Service token signature is invalid') {
    super(message);
    this.name = 'ServiceTokenSignatureError';
  }
}

class ServiceTokenClaimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceTokenClaimError';
  }
}

function isOxyServiceEnvironment(value: unknown): value is OxyServiceEnvironment {
  return (
    typeof value === 'string' && (OXY_SERVICE_ENVIRONMENTS as readonly string[]).includes(value)
  );
}

/**
 * Options for `server.middleware.auth()`.
 */
export interface AuthMiddlewareOptions {
  /** Reviewed server-owned route category. Unspecified routes refuse supervised users. */
  supervisedAction?: SupervisedAction;
  /** Enable debug logging (default: false) */
  debug?: boolean;
  /** Custom error handler - receives error object, can return response */
  onError?: (error: ApiError) => unknown;
  /** Load full user profile from API (default: false for performance) */
  loadUser?: boolean;
  /** Optional auth - attach user if token present but don't block (default: false) */
  optional?: boolean;
  /** Keep anonymous access, but reject every supplied invalid credential or authority outage. */
  strictOptionalBearer?: boolean;
  /**
   * Ask Oxy instead of reusing this server's recent successful validation
   * (`OxyServerConfig.sessionValidationCacheTtlMs`, 30 s). Oxy may itself
   * serve a cached answer; use `liveSession` for a live session-row read.
   */
  freshSession?: boolean;
  /** Require a live session-row read. Unsupported servers fail with 503. */
  liveSession?: boolean;
  /**
   * Called whenever a PRESENTED credential is refused, on the optional path as
   * well as the blocking one. Runs before the response (if any) and after
   * `req.oxyAuthRefusal` is set, so a host can raise its own alert or carry the
   * code into its request log. Throwing from it is swallowed — an observer must
   * not be able to turn a refusal into a 500.
   *
   * Refusal is about a credential that was offered and rejected: a request with
   * NO `Authorization` header is not refused and does not reach this.
   */
  onRefusal?: (refusal: OxyAuthRefusal) => void;
  /**
   * Public JWKS endpoint used for Ed25519 service-token verification. Defaults
   * to `/.well-known/jwks.json` on this Oxy client's configured API origin.
   */
  serviceTokenJwksUrl?: string;
  /**
   * Expected JWT issuer. Defaults to `'oxy-auth'`. Override only if you run
   * a private fork of the Oxy auth server under a different `iss` claim.
   */
  expectedIssuer?: string;
  /**
   * Own product receivers use their SDK's canonical `oxy-service:<appId>` audience.
   * First-party tokens must name that recipient exactly. External scoped tokens
   * also retain the legacy `oxy-api` audience. Other audience overrides remain exact.
   * Defaults to `OxyServerConfig.expectedAudience` when the server sets one,
   * else `oxy-api`.
   */
  expectedAudience?: string;
}

/**
 * What the middleware needs from the server it is mounted on. `OxyServer`
 * builds it; every member is resolved at call time, so a test can spy on the
 * server's own methods.
 */
export interface OxyMiddlewareHost {
  readonly baseURL: string;
  /** `OxyServerConfig.expectedAudience`: the audience `auth()` accepts when a mount names none. */
  readonly defaultAudience?: string;
  readonly jwksCache: ServiceTokenJwksCache;
  validateSession(
    sessionId: string,
    options?: {
      deviceFingerprint?: string;
      useHeaderValidation?: boolean;
      accessToken?: string;
      supervisedAction?: SupervisedAction;
      fresh?: boolean;
      liveSession?: boolean;
    },
  ): Promise<{ valid: boolean; user?: User; actor?: unknown; deviceId?: string | null } | null>;
  verifyActingAs(
    appId: string,
    userId: string,
    options?: {
      cache?: boolean;
      credentialId?: string;
      ownerAccountId?: string;
      environment?: string;
      requesterToken?: string;
      requesterContext?: string;
      presentedServiceToken?: string;
      taskId?: string;
      requesterId?: string;
      effect?: 'read' | 'write';
    },
  ): Promise<ServiceActingAsVerification | null>;
  introspectServiceToken?(token: string): Promise<ServiceIntrospection>;
  /** `OxyServer.appPermissionsFor` — what the person behind a request holds for this app. */
  appPermissionsFor(
    req: AppPermissionsRequest,
    options?: AppPermissionsOptions,
  ): Promise<OxyAppPermissions>;
  /** `OxyServer.accountAccessFor`. */
  accountAccessFor(
    req: AuthReq,
    accountId: string,
    options?: CallerAccessOptions,
  ): Promise<OxyAccountAccess>;
  /** `OxyServer.applicationAccessFor`. */
  applicationAccessFor(
    req: AuthReq,
    applicationId: string,
    options?: CallerAccessOptions,
  ): Promise<OxyApplicationAccess>;
}

/** Options of `middleware.requireAccountAccess` / `requireApplicationAccess`. */
export interface RequireAccessOptions extends CallerAccessOptions {
  /** The route parameter that names the account or application (`':appId'` → `'appId'`). */
  param: string;
  /**
   * What a refusal is answered: `403` (default; `401` without a session) or
   * `404` (`404` without a session too), for a surface that must not reveal
   * what exists. Oxy unreachable is always `503`.
   */
  deny?: OxyAccessDenyStatus;
  /**
   * `false` hands the {@link OxyAccessError} to `next(error)` instead of
   * answering; `accessErrorStatus(error, deny)` gives the status the
   * middleware would have used.
   */
  respond?: boolean;
}

/** Build the middleware set for one server. See `OxyServer.middleware`. */
export function createOxyMiddleware(host: OxyMiddlewareHost) {
  /**
   * Express.js authentication middleware
   *
   * Validates JWT tokens against the Oxy API and attaches user data to requests.
   * Uses server-side session validation for security (not just JWT decode).
   *
   * **Design note — jwtDecode vs jwt.verify:**
   * This middleware uses `jwtDecode()` (decode-only, NO signature check) for
   * user tokens, because third-party apps mounting `server.middleware.auth()` do not hold
   * the Oxy signing secret. **Every claim in a user token is therefore
   * attacker-controlled and proves nothing on its own.** The identity comes
   * from somewhere else entirely:
   * - A user token MUST carry a `sessionId`. That session is validated
   *   server-side via `session.validate()` (a success is reused for 30 s per
   *   session and bearer, see `./session.ts`; `freshSession` skips it), and the user id
   *   is read off the VALIDATED SESSION — never off the token. A token whose
   *   `userId` claim disagrees with the session is refused
   *   (`SESSION_USER_MISMATCH`); a token with no `sessionId` at all is
   *   refused outright (`SESSION_REQUIRED`). There is no local-claims path.
   * - Service tokens (type: 'service') ARE stateless, so they use Ed25519
   *   verification against Oxy's public JWKS and are additionally checked
   *   for `aud`, `iss`, `type`, time, attribution and scope claims. The
   *   algorithm is pinned to EdDSA and never read from the token: an HS256,
   *   `none` or any other JOSE header is refused before any key lookup.
   * - The backend's own `authMiddleware` uses `jwt.verify()` because it has
   *   direct access to `ACCESS_TOKEN_SECRET`.
   *
   * **Why session-less user tokens are refused rather than trusted:**
   * every user access token the Oxy API issues carries a `sessionId` (see
   * `packages/api/src/utils/sessionUtils.ts`, `generateSessionTokens` — the
   * only mint site for user tokens, including the OAuth code exchange). So
   * refusing session-less user tokens costs nothing legitimate, while
   * accepting them let anyone authenticate as anyone by hand-rolling a JWT
   * with a `userId` claim and a garbage signature.
   *
   * **Why the claimed user id is cross-checked against the session:**
   * `GET /session/validate/:sessionId` is UNAUTHENTICATED and does not bind
   * the bearer token — it returns whoever owns the session id it was handed.
   * Trusting the token's `userId` claim after a successful validation would
   * therefore let a caller holding ANY live session id (their own, for
   * instance) pair it with a forged `userId` and be trusted as that user.
   * `authSocket()` has always cross-checked this; the HTTP middleware now
   * does too.
   *
   * **Service-token delegation (X-Oxy-User-Id):**
   * When a service token is accompanied by `X-Oxy-User-Id`, the SDK calls
   * `verifyActingAs(appId, userId)` to confirm an explicit delegation
   * grant exists before attaching `req.userId`. A missing/expired grant
   * results in a 403 — there is no fail-open path.
   *
   * @example
   * ```typescript
   * import { OxyServer } from '@oxy.so/core/server';
   *
   * const server = new OxyServer({ baseURL: 'https://api.oxy.so' });
   *
   * // Protect all routes under /protected
   * app.use('/protected', server.middleware.auth());
   *
   * // Access user in route handler
   * app.get('/protected/me', (req, res) => {
   *   res.json({ userId: req.userId, user: req.user });
   * });
   *
   * // Load full user profile from API
   * app.use('/admin', server.middleware.auth({ loadUser: true }));
   *
   * // Optional auth - attach user if present, don't block if absent
   * app.use('/public', server.middleware.auth({ optional: true }));
   *
   * // Require a specific scope on a service-token-protected route
   * app.use('/internal/files', server.middleware.service(), server.middleware.requireScope('files:write'));
   * ```
   *
   * @param options Optional configuration
   * @returns Express middleware function
   */
  function auth(options: AuthMiddlewareOptions = {}) {
    const {
      debug = false,
      onError,
      onRefusal,
      loadUser = false,
      optional = false,
      serviceTokenJwksUrl = new URL('/.well-known/jwks.json', host.baseURL).toString(),
      expectedIssuer = OXY_JWT_ISSUER,
      expectedAudience = host.defaultAudience ?? OXY_JWT_AUDIENCE,
    } = options;
    const strictPresentedBearer = Boolean(
      options.supervisedAction || options.strictOptionalBearer || options.liveSession,
    );

    /**
     * Make a refusal observable to the HOST, without telling the client
     * anything it is not already told.
     *
     * Called at the top of every branch that rejects a PRESENTED credential,
     * including the ones `optional` then swallows — those are the expensive
     * ones, because they leave no trace anywhere else. The response bodies
     * below are untouched by design: what a client sees does not change.
     *
     * `warn`, not `debug`: a debug-gated reason is only there for whoever
     * already suspects this middleware, and the failure mode this exists for
     * is the one where nobody does. The volume is bounded by refusals, and a
     * host drowning in them has a fault worth the lines.
     */
    const recordRefusal = (
      req: AuthReq,
      refusal: { code: string; stage: OxyAuthRefusal['stage']; reason: string; status: number },
    ): void => {
      const recorded: OxyAuthRefusal = { ...refusal, optional };
      req.oxyAuthRefusal = recorded;
      logger.warn(`[oxy.auth] refused ${recorded.code}: ${recorded.reason}`, {
        component: 'auth',
        method: 'auth',
        code: recorded.code,
        stage: recorded.stage,
        reason: recorded.reason,
        status: recorded.status,
        // Says whether the client will see this status or the host's own
        // generic answer — the difference that made the JWKS outage invisible.
        optional: recorded.optional,
        path: req.path,
      });
      if (onRefusal) {
        try {
          onRefusal(recorded);
        } catch (observerError) {
          logger.warn(
            '[oxy.auth] onRefusal observer threw',
            {
              component: 'auth',
              method: 'auth',
            },
            observerError,
          );
        }
      }
    };

    // Return an async middleware function
    return async (req: AuthReq, res: AuthRes, next: AuthNext) => {
      try {
        // Extract token from Authorization header.
        // Node/Express normalizes `Authorization` to a string; we guard
        // against the (legal but unusual) string[] case anyway.
        const rawAuthHeader = req.headers.authorization;
        const authHeader = Array.isArray(rawAuthHeader) ? rawAuthHeader[0] : rawAuthHeader;
        const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;

        if (debug) {
          logger.debug(`[oxy.auth] ${req.method} ${req.path} | token: ${!!token}`, {
            component: 'auth',
            method: 'auth',
          });
        }

        if (!token) {
          if (optional && (!strictPresentedBearer || rawAuthHeader === undefined)) {
            req.userId = null;
            req.user = null;
            return next();
          }

          const error = {
            error: 'MISSING_TOKEN',
            message: 'Access token required',
            code: 'MISSING_TOKEN',
            status: 401,
          };
          if (onError) return onError(error);
          return res.status(401).json(error);
        }

        // Decode token to extract claims
        let decoded: JwtPayload;
        try {
          decoded = jwtDecode<JwtPayload>(token);
        } catch (decodeError) {
          recordRefusal(req, {
            code: 'INVALID_TOKEN_FORMAT',
            stage: 'token',
            reason: 'Bearer credential is not a decodable JWT',
            status: 401,
          });
          if (debug) {
            logger.debug(
              '[oxy.auth] Token decode failed',
              {
                component: 'auth',
                method: 'auth',
              },
              decodeError,
            );
          }
          if (optional && !strictPresentedBearer) {
            req.userId = null;
            req.user = null;
            return next();
          }

          const error = {
            error: 'INVALID_TOKEN_FORMAT',
            message: 'Invalid token format',
            code: 'INVALID_TOKEN_FORMAT',
            status: 401,
          };
          if (onError) return onError(error);
          return res.status(401).json(error);
        }

        // Handle service tokens (internal service-to-service auth)
        // Service tokens are stateless JWTs with type: 'service' — requires signature verification
        if (decoded.type === 'service') {
          if (options.liveSession) {
            const error = {
              error: 'SESSION_REQUIRED',
              message: 'A live user session is required',
              code: 'SESSION_REQUIRED',
              status: 403,
            };
            if (onError) return onError(error);
            return res.status(403).json(error);
          }
          // Verify JWT signature, then audience / issuer / type / appId claims.
          //
          // Signature verification uses Node crypto rather than
          // `jsonwebtoken` because this file also ships into RN/web bundles.
          // The middleware itself runs on Node hosts; `loadNodeCrypto` is
          // per-platform, so Metro never bundles a Node built-in reference.
          try {
            await verifyServiceTokenSignature(token, {
              jwksUrl: serviceTokenJwksUrl,
              cache: host.jwksCache,
            });
            verifyServiceTokenClaims(decoded, {
              audience: expectedAudience,
              issuer: expectedIssuer,
            });
          } catch (verifyError) {
            // Structure + signature + claim errors all map to 401. Anything
            // else (e.g. Node crypto failing to load on a misconfigured host)
            // genuinely IS a 500.
            if (
              verifyError instanceof ServiceTokenStructureError ||
              verifyError instanceof ServiceTokenSignatureError ||
              verifyError instanceof ServiceTokenClaimError
            ) {
              const code =
                verifyError instanceof ServiceTokenClaimError
                  ? 'INVALID_SERVICE_TOKEN_CLAIMS'
                  : 'INVALID_SERVICE_TOKEN';
              // The SDK's own message is the whole diagnostic value here —
              // "signing key is unknown" (rotated/unpublished kid), "key set
              // is unavailable" (JWKS empty, unreachable or malformed) and
              // "audience mismatch" are three different outages that answer
              // the client identically.
              recordRefusal(req, {
                code,
                stage: 'service-token',
                reason: `${verifyError.name}: ${verifyError.message}`,
                status: 401,
              });
              if (debug) {
                logger.debug('[oxy.auth] Service token rejected', {
                  component: 'auth',
                  method: 'auth.serviceToken',
                  reason: verifyError.name,
                  detail: verifyError.message,
                });
              }
              if (optional && !strictPresentedBearer) {
                req.userId = null;
                req.user = null;
                return next();
              }
              const error = {
                error: code,
                message: verifyError.message,
                code,
                status: 401,
              };
              if (onError) return onError(error);
              return res.status(401).json(error);
            }

            logger.error(
              '[oxy.auth] Unexpected error during service token verification',
              verifyError,
              {
                component: 'auth',
                method: 'auth.serviceToken',
              },
            );
            const error = {
              error: 'AUTH_INTERNAL_ERROR',
              message: 'Internal authentication error',
              code: 'AUTH_INTERNAL_ERROR',
              status: 500,
            };
            if (onError) return onError(error);
            return res.status(500).json(error);
          }

          // Check expiration — reject tokens at exact expiry second (use <=)
          const now = Math.floor(Date.now() / 1000);
          if (!Number.isInteger(decoded.exp) || (decoded.exp as number) <= now) {
            recordRefusal(req, {
              code: 'TOKEN_EXPIRED',
              stage: 'service-token',
              reason: Number.isInteger(decoded.exp)
                ? 'Service token expired'
                : 'Service token has no integer exp claim',
              status: 401,
            });
            if (optional && !strictPresentedBearer) {
              req.userId = null;
              req.user = null;
              return next();
            }
            const error = {
              error: 'TOKEN_EXPIRED',
              message: 'Service token expired',
              code: 'TOKEN_EXPIRED',
              status: 401,
            };
            if (onError) return onError(error);
            return res.status(401).json(error);
          }
          if (decoded.nbf !== undefined && (!Number.isInteger(decoded.nbf) || decoded.nbf > now)) {
            recordRefusal(req, {
              code: 'INVALID_SERVICE_TOKEN_CLAIMS',
              stage: 'service-token',
              reason: 'Service token is not yet valid (nbf)',
              status: 401,
            });
            const error = {
              error: 'INVALID_SERVICE_TOKEN_CLAIMS',
              message: 'Service token is not yet valid',
              code: 'INVALID_SERVICE_TOKEN_CLAIMS',
              status: 401,
            };
            if (onError) return onError(error);
            return res.status(401).json(error);
          }

          // Validate required service token fields. All of them are
          // required, `ownerAccountId` included: an optional billing
          // principal is one fallback away from being resolved from the
          // delegated user, which is the exact confusion ADR 0007 forbids.
          const appId = decoded.appId;
          const credentialId = decoded.credentialId;
          const ownerAccountId = decoded.ownerAccountId;
          const environment = decoded.environment;
          let firstParty = decoded.authority === 'first_party';
          const validAuthority =
            decoded.authority === undefined || decoded.authority === 'external' || firstParty;
          const validScopes = firstParty
            ? decoded.scopes === undefined &&
              credentialId?.toString().startsWith('wl_') &&
              decoded.tier === 'internal'
            : !(typeof credentialId === 'string' && credentialId.startsWith('wl_')) &&
              Array.isArray(decoded.scopes) &&
              decoded.scopes.every(
                (scope) => typeof scope === 'string' && scope.length > 0 && scope === scope.trim(),
              ) &&
              new Set(decoded.scopes).size === decoded.scopes.length;
          if (
            !isExactNonEmptyServiceClaim(appId) ||
            !isExactNonEmptyServiceClaim(decoded.appName) ||
            !isExactNonEmptyServiceClaim(credentialId) ||
            !isExactNonEmptyServiceClaim(ownerAccountId) ||
            !isOxyServiceEnvironment(environment) ||
            !validAuthority ||
            !validScopes
          ) {
            recordRefusal(req, {
              code: 'INVALID_SERVICE_TOKEN',
              stage: 'service-token',
              // Names the field rather than its value: an exact-match claim
              // failing on invisible whitespace reads as "present" in a log
              // that only says which claims were missing.
              reason: `Service token claims unusable (${
                [
                  !isExactNonEmptyServiceClaim(appId) ? 'appId' : null,
                  !isExactNonEmptyServiceClaim(decoded.appName) ? 'appName' : null,
                  !isExactNonEmptyServiceClaim(credentialId) ? 'credentialId' : null,
                  !isExactNonEmptyServiceClaim(ownerAccountId) ? 'ownerAccountId' : null,
                  !isOxyServiceEnvironment(environment) ? 'environment' : null,
                  !Array.isArray(decoded.scopes) ? 'scopes' : null,
                ]
                  .filter((field) => field !== null)
                  .join(', ') || 'scopes'
              })`,
              status: 401,
            });
            if (optional && !strictPresentedBearer) {
              req.userId = null;
              req.user = null;
              return next();
            }
            const error = {
              error: 'INVALID_SERVICE_TOKEN',
              message: 'Invalid service token: missing required claims',
              code: 'INVALID_SERVICE_TOKEN',
              status: 401,
            };
            if (onError) return onError(error);
            return res.status(401).json(error);
          }

          let effectiveScopes = decoded.scopes as string[];
          let commerce: FirstPartyCommerce | undefined;
          if (firstParty || expectedAudience.startsWith('oxy-service:')) {
            let live: ServiceIntrospection | undefined;
            try {
              live = await host.introspectServiceToken?.(token);
            } catch {
              return res.status(503).json({
                code: 'SERVICE_AUTHORITY_UNAVAILABLE',
                message: 'Service identity is temporarily unavailable',
              });
            }
            if (!live) return res.status(503).json({ code: 'SERVICE_AUTHORITY_UNAVAILABLE' });
            const declared = liveCommerce(live);
            if (declared === false) {
              recordRefusal(req, {
                code: 'INVALID_SERVICE_TOKEN',
                stage: 'service-token',
                reason: 'Live service identity carries a malformed commerce declaration',
                status: 401,
              });
              return res
                .status(401)
                .json({ code: 'INVALID_SERVICE_TOKEN', message: 'Service identity is inactive' });
            }
            if (
              !live.active ||
              (firstParty && live.authority !== 'first_party') ||
              (!firstParty && live.authority !== 'external') ||
              live.applicationId !== appId ||
              live.credentialId !== credentialId ||
              live.accountId !== ownerAccountId ||
              live.environment !== environment ||
              live.audience !== decoded.aud ||
              Date.parse(live.expiresAt) !== (decoded.exp as number) * 1000 ||
              Date.parse(live.expiresAt) <= Date.now()
            ) {
              return res
                .status(401)
                .json({ code: 'INVALID_SERVICE_TOKEN', message: 'Service identity is inactive' });
            }
            firstParty = live.authority === 'first_party';
            commerce = declared;
            if (live.authority === 'external')
              effectiveScopes = effectiveScopes.filter((scope) => live.scopes.includes(scope));
          }

          // Branding in a legacy/customer JWT never implies own authority.
          const tier: ServiceApp['tier'] = firstParty ? 'internal' : 'external';

          // Read delegated user ID from header
          const oxyUserIdRaw = req.headers['x-oxy-user-id'];
          const oxyUserId = isExactNonEmptyServiceClaim(oxyUserIdRaw) ? oxyUserIdRaw : null;
          if (oxyUserIdRaw !== undefined && oxyUserId === null) {
            recordRefusal(req, {
              code: 'INVALID_SERVICE_TOKEN_CLAIMS',
              stage: 'service-token',
              reason: 'X-Oxy-User-Id is not an exact non-empty id',
              status: 401,
            });
            const error = {
              error: 'INVALID_SERVICE_TOKEN_CLAIMS',
              message: 'Delegated user id must be an exact non-empty id',
              code: 'INVALID_SERVICE_TOKEN_CLAIMS',
              status: 401,
            };
            if (onError) return onError(error);
            return res.status(401).json(error);
          }

          // A service credential plus a user header is never a present user
          // session, even for an internal tier. Offline delegation is explicit.
          if (oxyUserId) {
            // C3: every service may only act as a user when an explicit
            // ServiceActingAs grant exists for that (appId, userId) pair.
            // Without the grant we MUST refuse — silently attaching
            // `req.userId = oxyUserId` would let any service impersonate
            // any user simply by setting the header.
            const grant = await host.verifyActingAs(appId, oxyUserId, {
              cache: false,
              credentialId: decoded.credentialId as string,
              ownerAccountId: decoded.ownerAccountId as string,
              environment: decoded.environment as string,
              presentedServiceToken: decoded.authority === 'first_party' ? token : undefined,
              requesterContext: isExactNonEmptyServiceClaim(req.headers['x-oxy-requester-context'])
                ? req.headers['x-oxy-requester-context']
                : undefined,
              taskId: isExactNonEmptyServiceClaim(req.headers['x-oxy-task-id'])
                ? req.headers['x-oxy-task-id']
                : undefined,
              requesterToken: isExactNonEmptyServiceClaim(req.headers['x-oxy-requester-token'])
                ? req.headers['x-oxy-requester-token']
                : undefined,
              requesterId: isExactNonEmptyServiceClaim(req.headers['x-oxy-requester-id'])
                ? req.headers['x-oxy-requester-id']
                : undefined,
              effect: ['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? '') ? 'read' : 'write',
            });
            if (!grant || !grant.authorized) {
              logger.warn('[oxy.auth] Service token rejected — no delegation grant', {
                component: 'auth',
                method: 'auth.serviceToken',
                appId,
                attemptedUserId: oxyUserId,
              });
              // A verifier with no service credentials of its own cannot
              // reach the verify endpoint at all, so `null` here can mean
              // "no grant" OR "this host cannot ask". Both refuse, and both
              // are worth naming on the request.
              recordRefusal(req, {
                code: 'SERVICE_ACTING_AS_UNAUTHORIZED',
                stage: 'service-token',
                reason: `No delegation grant for app ${appId} acting as ${oxyUserId} (or this verifier could not reach the grant check)`,
                status: 403,
              });
              const error = {
                error: 'SERVICE_ACTING_AS_UNAUTHORIZED',
                message: 'Service not authorized to act as this user',
                code: 'SERVICE_ACTING_AS_UNAUTHORIZED',
                status: 403,
              };
              if (onError) return onError(error);
              return res.status(403).json(error);
            }

            // ATTRIBUTION ONLY. `req.userId` answers "on whose behalf", never
            // "who pays": the billing principal stays `req.serviceApp
            // .ownerAccountId`, which this branch does not touch. Read it
            // through `getOxyBillingPrincipal` (`@oxy.so/core/server`), whose
            // return type a user id cannot satisfy (ADR 0007).
            req.userId = oxyUserId;
            req.user = { id: oxyUserId };
            req.serviceActingAs =
              grant.authority === 'first_party'
                ? {
                    userId: oxyUserId,
                    authority: 'first_party',
                    ...(grant.requesterContext ? { requesterContext: grant.requesterContext } : {}),
                    ...(grant.requesterId ? { requesterId: grant.requesterId } : {}),
                  }
                : {
                    userId: oxyUserId,
                    ...(grant.authority === 'external' ? { authority: 'external' as const } : {}),
                    scopes: grant.scopes ?? [],
                  };
          } else {
            // No X-Oxy-User-Id means the service is acting as itself.
            req.userId = null;
            req.user = null;
          }

          req.accessToken = token;
          req.serviceApp = {
            appId,
            appName: decoded.appName,
            credentialId,
            ownerAccountId,
            ...(firstParty
              ? { authority: 'first_party' as const, ...(commerce ? { commerce } : {}) }
              : {
                  ...(decoded.authority === 'external' ? { authority: 'external' as const } : {}),
                  scopes: effectiveScopes,
                }),
            environment,
            tier,
          };

          if (debug) {
            logger.debug(
              `[oxy.auth] Service token OK app=${decoded.appName} delegateUser=${oxyUserId || '(none)'}`,
              {
                component: 'auth',
                method: 'auth.serviceToken',
              },
            );
          }

          return next();
        }

        // The CLAIMED user id. Never trusted as an identity — it is only ever
        // compared against the id the validated session resolves to.
        const claimedUserId = readStringClaim(decoded.userId) ?? readStringClaim(decoded.id);
        if (!claimedUserId) {
          recordRefusal(req, {
            code: 'INVALID_TOKEN_PAYLOAD',
            stage: 'token',
            reason: 'Token carries no usable user id claim',
            status: 401,
          });
          if (optional && !strictPresentedBearer) {
            req.userId = null;
            req.user = null;
            return next();
          }

          const error = {
            error: 'INVALID_TOKEN_PAYLOAD',
            message: 'Token missing user ID',
            code: 'INVALID_TOKEN_PAYLOAD',
            status: 401,
          };
          if (onError) return onError(error);
          return res.status(401).json(error);
        }

        // Check token expiration locally first (fast path)
        // Reject tokens at exact expiry second (use <=)
        if (decoded.exp && decoded.exp <= Math.floor(Date.now() / 1000)) {
          recordRefusal(req, {
            code: 'TOKEN_EXPIRED',
            stage: 'token',
            reason: 'User access token expired',
            status: 401,
          });
          if (optional && !strictPresentedBearer) {
            req.userId = null;
            req.user = null;
            return next();
          }

          const error = {
            error: 'TOKEN_EXPIRED',
            message: 'Token expired',
            code: 'TOKEN_EXPIRED',
            status: 401,
          };
          if (onError) return onError(error);
          return res.status(401).json(error);
        }

        // A server-validated session is MANDATORY for a user token. The JWT
        // signature is not verified on this path, so a bare decoded token
        // proves nothing: without the session round-trip a forged token could
        // claim any user id. Mirrors `authSocket()`, which has always
        // required this.
        const sessionId = readStringClaim(decoded.sessionId);
        if (!sessionId) {
          recordRefusal(req, {
            code: 'SESSION_REQUIRED',
            stage: 'token',
            reason: 'User access token is not bound to a session',
            status: 401,
          });
          if (optional && !strictPresentedBearer) {
            req.userId = null;
            req.user = null;
            return next();
          }

          const error = {
            error: 'SESSION_REQUIRED',
            message: 'Access token is not bound to a session',
            code: 'SESSION_REQUIRED',
            status: 401,
          };
          if (onError) return onError(error);
          return res.status(401).json(error);
        }

        // Validate the token against the Oxy API. This proves the session is
        // real and unrevoked, AND yields the identity it belongs to.
        try {
          const validationResult = await host.validateSession(sessionId, {
            accessToken: token,
            supervisedAction: options.supervisedAction,
            fresh: options.freshSession,
            ...(options.liveSession ? { liveSession: true } : {}),
          });

          if (!validationResult || !validationResult.valid || !validationResult.user) {
            recordRefusal(req, {
              code: 'INVALID_SESSION',
              stage: 'session',
              reason: 'Session is invalid, revoked or expired',
              status: 401,
            });
            if (optional && !strictPresentedBearer) {
              req.userId = null;
              req.user = null;
              return next();
            }

            const error = {
              error: 'INVALID_SESSION',
              message: 'Session invalid or expired',
              code: 'INVALID_SESSION',
              status: 401,
            };
            if (onError) return onError(error);
            return res.status(401).json(error);
          }

          // The session — not the token — is the source of truth for identity.
          const validatedUserId = getUserIdentityId(validationResult.user);
          if (!validatedUserId) {
            recordRefusal(req, {
              code: 'INVALID_SESSION',
              stage: 'session',
              reason: 'Session did not resolve to a usable identity',
              status: 401,
            });
            if (optional && !strictPresentedBearer) {
              req.userId = null;
              req.user = null;
              return next();
            }

            const error = {
              error: 'INVALID_SESSION',
              message: 'Session did not resolve to a usable identity',
              code: 'INVALID_SESSION',
              status: 401,
            };
            if (onError) return onError(error);
            return res.status(401).json(error);
          }

          if (validatedUserId !== claimedUserId) {
            // Session-id/claim confusion: the caller presented a live session
            // that belongs to somebody else. Worth a warning — it has no
            // benign cause. Ids only; never the token or the payload.
            logger.warn('[oxy.auth] Token rejected — claimed user does not own the session', {
              component: 'auth',
              method: 'auth',
              claimedUserId,
              validatedUserId,
            });
            recordRefusal(req, {
              code: 'SESSION_USER_MISMATCH',
              stage: 'session',
              reason: 'Token user claim does not own the presented session',
              status: 401,
            });

            if (optional && !strictPresentedBearer) {
              req.userId = null;
              req.user = null;
              return next();
            }

            const error = {
              error: 'SESSION_USER_MISMATCH',
              message: 'Token user does not match the session',
              code: 'SESSION_USER_MISMATCH',
              status: 401,
            };
            if (onError) return onError(error);
            return res.status(401).json(error);
          }

          // Who acted, and as whom — from the session authority's answer
          // (#1520), never from a header or this undecoded token. An API that
          // predates the field answers without it, and that is `null` here:
          // "not reported", never a guess that the subject acted for itself.
          // A chain naming a DIFFERENT effective account than the session
          // resolved to has no benign cause and is refused like a user
          // mismatch.
          const actor = readActorChain(validationResult.actor);
          if (actor === 'invalid' || (actor && actor.effectiveAccountId !== validatedUserId)) {
            logger.warn('[oxy.auth] Session rejected — actor chain does not describe the session', {
              component: 'auth',
              method: 'auth',
              validatedUserId,
            });
            recordRefusal(req, {
              code: 'SESSION_ACTOR_MISMATCH',
              stage: 'session',
              reason: 'Session actor chain does not describe the validated session',
              status: 401,
            });
            if (optional && !strictPresentedBearer) {
              req.userId = null;
              req.user = null;
              return next();
            }

            const error = {
              error: 'SESSION_ACTOR_MISMATCH',
              message: 'Session actor does not match the session',
              code: 'SESSION_ACTOR_MISMATCH',
              status: 401,
            };
            if (onError) return onError(error);
            return res.status(401).json(error);
          }

          req.userId = validatedUserId;
          req.oxyActor = actor;
          req.accessToken = token;
          req.sessionId = sessionId;
          req.oxyDeviceId =
            typeof validationResult.deviceId === 'string' && validationResult.deviceId !== ''
              ? validationResult.deviceId
              : null;
          // Session validation already returned the full user, so `loadUser`
          // costs no extra round-trip.
          // One id source: the one `getUserIdentityId` validated (`id`, else `_id`).
          req.user = loadUser
            ? ({ ...validationResult.user, id: validatedUserId } as OxyRequestUser)
            : { id: validatedUserId };

          if (debug) {
            logger.debug(`[oxy.auth] OK user=${validatedUserId} session=${sessionId}`, {
              component: 'auth',
              method: 'auth',
            });
          }

          return next();
        } catch (validationError) {
          // A verified authorization denial is not an anonymous visitor, including optional routes.
          if (extractErrorStatus(validationError) === 403) {
            const refusal = {
              error: 'SESSION_POLICY_DENIED',
              code: 'SESSION_POLICY_DENIED',
              message: 'This account is not authorized for this operation',
              status: 403,
            };
            recordRefusal(req, {
              code: refusal.code,
              stage: 'session',
              reason: refusal.message,
              status: 403,
            });
            if (onError) return onError(refusal);
            return res.status(403).json(refusal);
          }
          // A temporary authority failure is not a revoked session or an anonymous visitor.
          const authorityUnavailable = extractErrorStatus(validationError) === 503;
          const validationStatus =
            authorityUnavailable ||
            (strictPresentedBearer && extractErrorStatus(validationError) !== 401)
              ? 503
              : 401;
          recordRefusal(req, {
            code: 'SESSION_VALIDATION_ERROR',
            stage: 'session',
            // Name and transport code only. The message of a failed
            // `validateSession` can carry the request URL, and that URL
            // contains the session id — which is a credential.
            reason: `Session validation call failed (${describeErrorSafely(validationError)})`,
            status: validationStatus,
          });
          if (debug) {
            logger.debug(
              '[oxy.auth] Session validation failed',
              {
                component: 'auth',
                method: 'auth',
              },
              validationError,
            );
          }

          if (optional && !strictPresentedBearer && !authorityUnavailable) {
            req.userId = null;
            req.user = null;
            return next();
          }

          const error = {
            error: 'SESSION_VALIDATION_ERROR',
            message: 'Session validation failed',
            code: 'SESSION_VALIDATION_ERROR',
            status: validationStatus,
          };
          if (onError) return onError(error);
          return res.status(validationStatus).json(error);
        }
      } catch (error) {
        const handled = toOxyApiError(error) as Error & {
          code?: string;
          status?: number;
          details?: Record<string, unknown>;
        };
        const apiError: ApiError = {
          message: handled.message || 'Authentication error',
          code: handled.code ?? 'AUTH_ERROR',
          status: handled.status ?? 500,
          details: handled.details,
        };

        if (debug) {
          logger.debug(
            '[oxy.auth] Error',
            {
              component: 'auth',
              method: 'auth',
            },
            apiError,
          );
        }

        if (onError) return onError(apiError);
        return res.status(apiError.status).json(apiError);
      }
    };
  }

  /**
   * Socket.IO authentication middleware factory
   *
   * Returns a middleware function for Socket.IO that validates JWT tokens
   * from the handshake auth object and attaches user data to the socket.
   *
   * Uses `jwtDecode()` + API session validation (same rationale as `auth()`).
   *
   * @example
   * ```typescript
   * import { OxyServer } from '@oxy.so/core/server';
   * import { Server } from 'socket.io';
   *
   * const server = new OxyServer({ baseURL: 'https://api.oxy.so' });
   * const io = new Server(server);
   *
   * // Authenticate all socket connections
   * io.use(server.middleware.socket());
   *
   * io.on('connection', (socket) => {
   *   console.log('Authenticated user:', socket.data.userId);
   * });
   * ```
   */
  function socket(options: { debug?: boolean; supervisedAction?: SupervisedAction } = {}) {
    const { debug = false } = options;

    return async (socket: SocketLike, next: (err?: Error) => void) => {
      try {
        const token = socket.handshake?.auth?.token;

        if (!token) {
          return next(new Error('Authentication required'));
        }

        let decoded: JwtPayload;
        try {
          decoded = jwtDecode<JwtPayload>(token);
        } catch (decodeError) {
          if (debug) {
            logger.debug(
              '[oxy.authSocket] Token decode failed',
              {
                component: 'auth',
                method: 'authSocket',
              },
              decodeError,
            );
          }
          return next(new Error('Invalid token'));
        }

        const claimedUserId = readStringClaim(decoded.userId) ?? readStringClaim(decoded.id);
        if (!claimedUserId) {
          return next(new Error('Invalid token payload'));
        }

        // Check expiration — reject tokens at exact expiry second (use <=)
        if (decoded.exp && decoded.exp <= Math.floor(Date.now() / 1000)) {
          return next(new Error('Token expired'));
        }

        // A server-validated session is mandatory. A bare decoded JWT proves
        // nothing — the signature is not verified here, so without a session
        // round-trip a forged token could claim any user id.
        const sessionId = readStringClaim(decoded.sessionId);
        if (!sessionId) {
          return next(new Error('Session required'));
        }

        let userId = claimedUserId;
        try {
          const result = await host.validateSession(sessionId, {
            accessToken: token,
            supervisedAction: options.supervisedAction,
          });
          if (!result || !result.valid || !result.user) {
            return next(new Error('Session invalid'));
          }

          // The session is the source of truth. The client-claimed user id
          // must match the server-validated identity, otherwise a valid
          // session could be paired with a forged user id.
          const validatedUserId = getUserIdentityId(result.user);
          if (!validatedUserId || validatedUserId !== claimedUserId) {
            return next(new Error('Session user mismatch'));
          }

          userId = validatedUserId;
        } catch (validateErr) {
          if (debug) {
            logger.debug(
              '[oxy.authSocket] Session validation failed',
              {
                component: 'auth',
                method: 'authSocket',
              },
              validateErr,
            );
          }
          return next(new Error('Session validation failed'));
        }

        // Attach user data to socket. We expose BOTH `socket.data.userId`
        // (the official Socket.IO data slot) and `socket.user` because
        // every consumer in this ecosystem (Mention, Allo, api/server.ts)
        // reads from `socket.user.id`.
        socket.data = socket.data || {};
        socket.data.userId = userId;
        socket.data.sessionId = sessionId;
        socket.data.token = token;

        socket.user = { id: userId, userId, sessionId };

        if (debug) {
          logger.debug(`[oxy.authSocket] OK user=${userId}`, {
            component: 'auth',
            method: 'authSocket',
          });
        }

        next();
      } catch (err) {
        if (debug) {
          logger.debug(
            '[oxy.authSocket] Error',
            {
              component: 'auth',
              method: 'authSocket',
            },
            err,
          );
        }
        next(new Error('Authentication error'));
      }
    };
  }
  /**
   * Express.js middleware that only allows service tokens.
   * Use this for internal-only endpoints that should not be accessible
   * to regular users or API key consumers.
   *
   * @example
   * ```typescript
   * // Protect internal endpoints
   * app.use('/internal', server.middleware.service());
   *
   * app.post('/internal/trigger', (req, res) => {
   *   console.log('Service app:', req.serviceApp);
   *   console.log('Acting on behalf of user:', req.userId);
   * });
   * ```
   */
  function service(
    options: {
      debug?: boolean;
      /** Observe refusals on the service lane; forwarded straight to `auth()`. */
      onRefusal?: (refusal: OxyAuthRefusal) => void;
      serviceTokenJwksUrl?: string;
      expectedIssuer?: string;
      expectedAudience?: string;
    } = {},
  ) {
    const innerAuth = auth({ ...options });

    return async (req: AuthReq, res: AuthRes, next: AuthNext) => {
      await innerAuth(req, res, () => {
        if (!req.serviceApp) {
          return res.status(403).json({
            error: 'Service token required',
            message: 'This endpoint is only accessible to internal services',
            code: 'SERVICE_TOKEN_REQUIRED',
          });
        }
        next();
      });
    };
  }

  /**
   * Express.js middleware that enforces a specific service-token scope.
   *
   * Mount AFTER `auth()` / `serviceAuth()` — relies on `req.serviceApp` and
   * (when delegation is in effect) `req.serviceActingAs.scopes`. App-only
   * service requests require the app scope. Delegated user requests require
   * BOTH the app scope and the per-user delegation scope.
   *
   * The intersection is the point, not a redundancy, because the two scope
   * lists answer different questions and neither implies the other:
   *
   *   `serviceApp.scopes`      what the PLATFORM allows this application to do
   *                            (credential ∩ application ceiling, at mint time)
   *   `serviceActingAs.scopes` what THIS USER allowed it to do (`app_grants`)
   *
   * Requiring only the app scope would let an application do to a user
   * something that user never consented to; requiring only the grant would let
   * a user hand an application authority staff never gave it, so a revoked
   * platform scope would keep working for every user who had already
   * consented. Effective authority is the intersection, and this is where it
   * is taken.
   *
   * Requests authenticated as a regular user (no service token) are rejected
   * with 403 — scope-protected endpoints are service-to-service by design.
   *
   * @example
   * ```typescript
   * app.use(
   *   '/internal/files',
   *   server.middleware.service(),
   *   server.middleware.requireScope('files:write'),
   * );
   * ```
   */
  function requireScope(scope: string) {
    if (typeof scope !== 'string' || scope.length === 0) {
      throw new Error('requireScope: scope must be a non-empty string');
    }

    return (req: AuthReq, res: AuthRes, next: AuthNext): void => {
      const appScopes = req.serviceApp?.scopes ?? [];
      const delegatedScopes = req.serviceActingAs?.scopes ?? [];

      if (!req.serviceApp) {
        res.status(403).json({
          error: 'SERVICE_TOKEN_REQUIRED',
          message: 'Scope-protected endpoint requires a service token',
          code: 'SERVICE_TOKEN_REQUIRED',
          status: 403,
        });
        return;
      }

      if (
        req.serviceApp.authority === 'first_party' &&
        (!req.serviceActingAs || req.serviceActingAs.authority === 'first_party')
      ) {
        next();
        return;
      }
      const appHasScope = req.serviceApp.authority === 'first_party' || appScopes.includes(scope);
      const delegationHasScope = delegatedScopes.includes(scope);
      const hasRequiredScope = req.serviceActingAs
        ? appHasScope && delegationHasScope
        : appHasScope;

      if (hasRequiredScope) {
        next();
        return;
      }

      logger.warn('[oxy.auth] Service token missing required scope', {
        component: 'auth',
        method: 'requireScope',
        appId: req.serviceApp.appId,
        required: scope,
      });
      res.status(403).json({
        error: 'INSUFFICIENT_SCOPE',
        message: `Required scope '${scope}' not granted`,
        code: 'INSUFFICIENT_SCOPE',
        status: 403,
      });
    };
  }

  /**
   * Express route guard: the PERSON behind this request must hold `permission`,
   * one of THIS application's own declared keys (application roles,
   * `docs/auth/application-roles.md`). Mount after `auth()` (or the composed
   * `createOxyAuthMiddleware`).
   *
   * Refusals answer `deny` — `404` by default, so a non-holder (and a request
   * with no session) cannot tell the route exists; `403` (`401` without a
   * session) when the surface is public knowledge. Oxy being unreachable
   * answers `503` and a missing application id `500`: both DENY, neither is
   * ever treated as "no permissions". A service-token request — delegated or
   * not — is refused: operator powers are exercised by a person in a session.
   *
   * On success the answer is on `req.oxyAppPermissions` (its `operatorId` is the
   * human to record in an audit log). Answers are cached 30 s per session; pass
   * `fresh: true` on writes to ask Oxy every time.
   *
   * @example
   * ```typescript
   * app.use(
   *   '/internal/payments',
   *   server.middleware.auth(),
   *   server.middleware.requireAppPermission('payments.operate'),
   * );
   * router.post('/refunds', server.middleware.requireAppPermission('payments.operate', { fresh: true }), handler);
   * ```
   */
  function requireAppPermission(permission: string, options: RequireAppPermissionOptions = {}) {
    assertApplicationPermissionKey(permission);
    const { deny = 404, respond = true, ...lookup } = options;
    if (deny !== 403 && deny !== 404) {
      throw new Error('requireAppPermission: deny must be 403 or 404');
    }

    return async (req: AuthReq, res: AuthRes, next: AuthNext): Promise<void> => {
      let refusal: OxyAppPermissionError;
      try {
        const held = await host.appPermissionsFor(req, lookup);
        if (held.has(permission)) {
          req.oxyAppPermissions = held;
          next();
          return;
        }
        refusal = new OxyAppPermissionError(
          'APP_PERMISSION_DENIED',
          `Missing application permission ${permission}`,
          { permission },
        );
      } catch (error) {
        if (!(error instanceof OxyAppPermissionError)) {
          next(error);
          return;
        }
        refusal = new OxyAppPermissionError(error.code, error.message, {
          permission,
          cause: error.cause ?? error,
        });
      }

      if (refusal.code !== 'APP_PERMISSION_DENIED') {
        logger.warn(`[oxy.auth] requireAppPermission refused ${refusal.code}`, {
          component: 'auth',
          method: 'requireAppPermission',
          permission,
          code: refusal.code,
          path: req.path,
        });
      }
      if (!respond) {
        next(refusal);
        return;
      }
      const status = appPermissionErrorStatus(refusal, deny);
      res.status(status).json(appPermissionErrorBody(status));
    };
  }

  /**
   * One gate for both caller-access readers: read the id from the route
   * parameter, ask, admit on `permission`, answer a refusal by its outcome.
   */
  function requireCallerAccess<T extends { has(permission: string): boolean }>(
    method: 'requireAccountAccess' | 'requireApplicationAccess',
    permission: string,
    options: RequireAccessOptions,
    read: (req: AuthReq, id: string, lookup: CallerAccessOptions) => Promise<T>,
    admit: (req: AuthReq, access: T) => void,
  ) {
    const { param, deny = 403, respond = true, ...lookup } = options;
    if (typeof permission !== 'string' || permission.trim() === '') {
      throw new Error(`${method}: permission must be a non-empty string`);
    }
    if (typeof param !== 'string' || param.trim() === '') {
      throw new Error(`${method}: param must name the route parameter that holds the id`);
    }
    if (deny !== 403 && deny !== 404) {
      throw new Error(`${method}: deny must be 403 or 404`);
    }

    return async (req: AuthReq, res: AuthRes, next: AuthNext): Promise<void> => {
      let refusal: OxyAccessError;
      const id = req.params?.[param];
      try {
        if (typeof id !== 'string' || id === '') {
          throw new OxyAccessError('ACCESS_DENIED', `No ${param} on this route`);
        }
        const access = await read(req, id, lookup);
        if (access.has(permission)) {
          admit(req, access);
          next();
          return;
        }
        refusal = new OxyAccessError('ACCESS_DENIED', `Missing permission ${permission}`, {
          permission,
        });
      } catch (error) {
        if (!(error instanceof OxyAccessError)) {
          next(error);
          return;
        }
        refusal = new OxyAccessError(error.code, error.message, {
          permission,
          cause: error.cause ?? error,
        });
      }

      if (refusal.code === 'ACCESS_UNAVAILABLE') {
        logger.warn(`[oxy.auth] ${method} could not ask Oxy`, {
          component: 'auth',
          method,
          permission,
          path: req.path,
        });
      }
      if (!respond) {
        next(refusal);
        return;
      }
      const status = accessErrorStatus(refusal, deny);
      res.status(status).json(authorityErrorBody(status));
    };
  }

  /**
   * Express middleware: the person behind the request must hold `permission`
   * in the Oxy ACCOUNT named by the route parameter `param` (an organization,
   * store, channel). Mount after `auth()`. On success the answer is on
   * `req.oxyAccountAccess`. See `OxyServer.accountAccessFor`.
   *
   * @example
   * ```typescript
   * router.patch('/stores/:storeId', oxy.middleware.requireAccountAccess('account:update', { param: 'storeId', fresh: true }), handler);
   * ```
   */
  function requireAccountAccess(permission: string, options: RequireAccessOptions) {
    return requireCallerAccess(
      'requireAccountAccess',
      permission,
      options,
      (req, id, lookup) => host.accountAccessFor(req, id, lookup),
      (req, access) => {
        req.oxyAccountAccess = access;
      },
    );
  }

  /**
   * Express middleware: the person behind the request must hold the
   * application permission `permission` (`app:read`, `app:update`,
   * `webhooks:update`, …) over the APPLICATION named by the route parameter
   * `param`, through the account that owns it. Mount after `auth()`. On
   * success the answer is on `req.oxyApplicationAccess`. See
   * `OxyServer.applicationAccessFor`; for THIS backend's own operator keys use
   * `requireAppPermission` instead.
   *
   * @example
   * ```typescript
   * router.get('/apps/:appId/payments', oxy.middleware.requireApplicationAccess('app:read', { param: 'appId' }), handler);
   * ```
   */
  function requireApplicationAccess(permission: string, options: RequireAccessOptions) {
    return requireCallerAccess(
      'requireApplicationAccess',
      permission,
      options,
      (req, id, lookup) => host.applicationAccessFor(req, id, lookup),
      (req, access) => {
        req.oxyApplicationAccess = access;
      },
    );
  }

  return {
    auth,
    socket,
    service,
    requireScope,
    requireAppPermission,
    requireAccountAccess,
    requireApplicationAccess,
  };
}

/** The middleware set `OxyServer.middleware` exposes. */
export type OxyMiddleware = ReturnType<typeof createOxyMiddleware>;

// ---------------------------------------------------------------------------
// Service token verification helpers
// ---------------------------------------------------------------------------

export interface ServiceTokenPublicJwk {
  readonly kty: 'OKP';
  readonly crv: 'Ed25519';
  readonly x: string;
  readonly use: 'sig';
  readonly alg: 'EdDSA';
  readonly kid: string;
}

function isExactNonEmptyServiceClaim(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

export interface ServiceTokenJwksCache {
  keys: Map<string, ServiceTokenPublicJwk>;
  expiresAt: number;
  lastAttemptAt: number;
  pending?: Promise<void>;
}

const JWKS_CACHE_MS = 5 * 60 * 1000;
const JWKS_UNKNOWN_KID_REFRESH_MS = 60 * 1000;
const JWKS_FETCH_TIMEOUT_MS = 5_000;
const JWKS_MAX_BYTES = 64 * 1024;
const JWKS_MAX_KEYS = 20;

export function parseJsonSegment(segment: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(segment))
    throw new ServiceTokenStructureError('Service token segment is not base64url');
  const bytes = Buffer.from(segment, 'base64url');
  if (bytes.toString('base64url') !== segment)
    throw new ServiceTokenStructureError('Service token segment is not canonical base64url');
  try {
    const value = JSON.parse(bytes.toString('utf8')) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new Error('not an object');
    return value as Record<string, unknown>;
  } catch {
    throw new ServiceTokenStructureError('Service token segment is not a JSON object');
  }
}

function parseServiceTokenJwks(value: unknown): Map<string, ServiceTokenPublicJwk> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new ServiceTokenSignatureError('Oxy JWKS is malformed');
  const keys = (value as { keys?: unknown }).keys;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > JWKS_MAX_KEYS)
    throw new ServiceTokenSignatureError('Oxy JWKS has an invalid key set');
  const result = new Map<string, ServiceTokenPublicJwk>();
  for (const value of keys) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new ServiceTokenSignatureError('Oxy JWKS contains a malformed key');
    const key = value as Record<string, unknown>;
    if (
      key.kty !== 'OKP' ||
      key.crv !== 'Ed25519' ||
      typeof key.x !== 'string' ||
      key.x.length === 0 ||
      key.use !== 'sig' ||
      key.alg !== 'EdDSA' ||
      typeof key.kid !== 'string' ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(key.kid) ||
      Object.prototype.hasOwnProperty.call(key, 'd') ||
      result.has(key.kid)
    )
      throw new ServiceTokenSignatureError('Oxy JWKS contains an unsupported or duplicate key');
    const x = Buffer.from(key.x, 'base64url');
    if (x.length !== 32 || x.toString('base64url') !== key.x) {
      throw new ServiceTokenSignatureError('Oxy JWKS contains an invalid Ed25519 key');
    }
    result.set(key.kid, key as unknown as ServiceTokenPublicJwk);
  }
  return result;
}

async function refreshServiceTokenJwks(url: string, cache: ServiceTokenJwksCache): Promise<void> {
  if (cache.pending) return cache.pending;
  cache.lastAttemptAt = Date.now();
  cache.pending = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), JWKS_FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: controller.signal,
        redirect: 'error',
      });
      if (!response.ok)
        throw new ServiceTokenSignatureError(`Oxy JWKS returned HTTP ${response.status}`);
      const source = await response.text();
      if (Buffer.byteLength(source, 'utf8') > JWKS_MAX_BYTES)
        throw new ServiceTokenSignatureError('Oxy JWKS exceeds the size limit');
      cache.keys = parseServiceTokenJwks(JSON.parse(source) as unknown);
      cache.expiresAt = Date.now() + JWKS_CACHE_MS;
    } finally {
      clearTimeout(timeout);
    }
  })();
  try {
    await cache.pending;
  } finally {
    cache.pending = undefined;
  }
}

export async function resolveServiceTokenPublicKey(
  kid: string,
  url: string,
  cache: ServiceTokenJwksCache,
): Promise<ServiceTokenPublicJwk> {
  const now = Date.now();
  const cached = cache.keys.get(kid);
  if (cached && cache.expiresAt > now) return cached;
  const mayRefresh =
    cache.expiresAt <= now || now - cache.lastAttemptAt >= JWKS_UNKNOWN_KID_REFRESH_MS;
  if (mayRefresh) {
    try {
      await refreshServiceTokenJwks(url, cache);
    } catch {
      const stillValid = cache.keys.get(kid);
      if (stillValid && cache.expiresAt > Date.now()) return stillValid;
      throw new ServiceTokenSignatureError('Oxy service-token key set is unavailable');
    }
  }
  const resolved = cache.keys.get(kid);
  if (!resolved || cache.expiresAt <= Date.now())
    throw new ServiceTokenSignatureError('Service token signing key is unknown');
  return resolved;
}

/**
 * Ed25519 verification against Oxy's published JWKS (ADR 0012). The algorithm
 * is pinned: the header must be exactly `{ alg: 'EdDSA', typ: 'JWT', kid }`,
 * so HS256, `none` and every other header is refused before any key lookup.
 */
async function verifyServiceTokenSignature(
  token: string,
  options: { jwksUrl: string; cache: ServiceTokenJwksCache },
): Promise<void> {
  const nodeCrypto = await loadNodeCrypto();
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new ServiceTokenStructureError(`Service token must have 3 parts, got ${parts.length}`);
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  if (!headerB64 || !payloadB64 || !signatureB64) {
    throw new ServiceTokenStructureError('Service token has empty segment');
  }
  const header = parseJsonSegment(headerB64);
  if (
    Object.keys(header).length !== 3 ||
    header.alg !== 'EdDSA' ||
    header.typ !== 'JWT' ||
    typeof header.kid !== 'string' ||
    !/^[A-Za-z0-9._-]{1,128}$/.test(header.kid)
  )
    throw new ServiceTokenStructureError('Service token JOSE header is not supported');
  const jwk = await resolveServiceTokenPublicKey(header.kid, options.jwksUrl, options.cache);
  let publicKey: Awaited<ReturnType<typeof nodeCrypto.createPublicKey>>;
  try {
    publicKey = nodeCrypto.createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    throw new ServiceTokenSignatureError('Service token public key is invalid');
  }
  const signature = Buffer.from(signatureB64, 'base64url');
  if (signature.toString('base64url') !== signatureB64 || signature.length !== 64)
    throw new ServiceTokenStructureError('Service token signature is malformed');
  if (!nodeCrypto.verify(null, Buffer.from(`${headerB64}.${payloadB64}`), publicKey, signature))
    throw new ServiceTokenSignatureError();
}

/**
 * Read a JWT claim that is only usable as a non-empty string.
 *
 * A decoded payload is attacker-controlled JSON: a claim the type declares as
 * `string` can arrive as a number, an object, or `null`. Narrowing here keeps
 * those values out of URL construction and identity comparison, so an
 * unexpected shape becomes a 401 rather than a stringified surprise.
 */
/**
 * A short, log-safe description of a thrown value: its class name and, when the
 * transport attached one, its `code` (`ECONNREFUSED`, `ETIMEDOUT`, `ENOTFOUND`
 * …). Never the message — a failed request's message can quote the URL it was
 * made against, and a session-validation URL contains the session id.
 */
function describeErrorSafely(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code)
    ? `${error.name}: ${code}`
    : error.name;
}

function readStringClaim(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Resolve the canonical user id from a validated session's user object.
 *
 * The API serializer emits `id`, but some upstream shapes carry a raw `_id`
 * instead. We accept either, but only a non-empty string — anything else
 * means the validated identity is unusable and the caller must reject.
 */
function getUserIdentityId(user: User): string | null {
  const candidate =
    (user as { id?: unknown; _id?: unknown }).id ?? (user as { id?: unknown; _id?: unknown })._id;
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : null;
}

/**
 * Verify that a decoded service-token payload carries the expected `aud`,
 * `iss`, and `type` claims. Throws `ServiceTokenClaimError` on mismatch.
 * This is the defence against the H4 vulnerability where a recovery / 2FA /
 * access token signed by the same shared secret could be replayed as a
 * service token because no claim binding existed.
 */
function verifyServiceTokenClaims(
  decoded: JwtPayload,
  expected: { audience: string; issuer: string },
): void {
  if (!hasBoundedServiceTokenLifetime(decoded)) {
    throw new ServiceTokenClaimError(
      'Service token lifetime must be positive and at most 300 seconds',
    );
  }
  if (decoded.type !== 'service') {
    throw new ServiceTokenClaimError(`Service token has unexpected type '${String(decoded.type)}'`);
  }
  if (decoded.iss !== expected.issuer) {
    throw new ServiceTokenClaimError(
      `Service token issuer mismatch: expected '${expected.issuer}', got '${String(decoded.iss)}'`,
    );
  }
  const aud = decoded.aud;
  // This branch runs only after signature verification. Legacy external tokens
  // keep their scoped API audience; they never gain first-party authority.
  const external = decoded.authority === undefined || decoded.authority === 'external';
  const accepted =
    external && expected.audience.startsWith('oxy-service:')
      ? [expected.audience, OXY_JWT_AUDIENCE]
      : [expected.audience];
  const matches =
    decoded.authority === 'first_party'
      ? typeof aud === 'string' && aud === expected.audience
      : Array.isArray(aud)
        ? aud.some((value) => accepted.includes(value))
        : accepted.includes(aud ?? '');
  if (!matches) {
    throw new ServiceTokenClaimError(
      `Service token audience mismatch: expected '${expected.audience}'`,
    );
  }
}

/**
 * Parse the session authority's actor chain. `null` when the API did not send
 * one; `'invalid'` when it sent something that is not a chain, which the caller
 * refuses rather than ignores.
 */
function readActorChain(raw: unknown): AccountActorChain | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  const parsed = accountActorChainSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'invalid';
}

// ---------------------------------------------------------------------------
// Local request/response/socket typing
//
// Express's types are an optional peer (we don't want to take a hard dep on
// `@types/express` from a platform-agnostic SDK). The structural subset below
// captures everything this middleware actually touches, so consumers get type
// checking without us coupling to Express's full surface.
// ---------------------------------------------------------------------------

interface AuthReq {
  method?: string;
  path?: string;
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
  userId?: string | null;
  // The same shape `OxyAuthRequest` (./auth) declares, so an app that augments
  // Express's `Request` with `OxyRequestUser` can mount these handlers as is.
  user?: OxyRequestUser | null;
  accessToken?: string;
  sessionId?: string | null;
  oxyDeviceId?: string | null;
  serviceApp?: ServiceApp;
  serviceActingAs?:
    | { userId: string; authority?: 'external'; scopes: string[] }
    | { userId: string; authority: 'first_party'; scopes?: never; requesterContext?: string };
  oxyActor?: AccountActorChain | null;
  oxyAuthRefusal?: OxyAuthRefusal;
  oxyAppPermissions?: OxyAppPermissions;
  oxyAccountAccess?: OxyAccountAccess;
  oxyApplicationAccess?: OxyApplicationAccess;
  params?: Record<string, string | string[] | undefined>;
}

interface AuthRes {
  status(code: number): AuthRes;
  json(body: unknown): unknown;
}

type AuthNext = (err?: unknown) => void;

interface SocketLike {
  handshake?: { auth?: { token?: string } };
  data?: Record<string, unknown>;
  user?: { id: string; userId: string; sessionId?: string | null };
}
