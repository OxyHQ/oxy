import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type {
  AuthMiddlewareOptions,
  OxyAuthRefusal,
  OxyMiddleware,
  ServiceApp,
} from './middleware';
import type { AccountActorChain } from '@oxy.so/contracts';
import type { OxyAppPermissions } from './appPermissions';
import type { OxyAccountAccess, OxyApplicationAccess } from './callerAccess';
import { logger } from '../logger';
import {
  OXY_SERVICE_ENVIRONMENTS,
  type OxyServiceEnvironment,
} from '../utils/oxyServiceEnvironment';

export { OXY_SERVICE_ENVIRONMENTS };
export type { OxyServiceEnvironment, OxyAuthRefusal };

export interface OxyRequestUser {
  id: string;
  _id?: string;
  username?: string;
  email?: string;
  avatar?: string;
  [key: string]: unknown;
}

export type OxyServiceAppContext = ServiceApp;

export type OxyServiceActingAsContext =
  | {
      userId: string;
      authority: 'first_party';
      scopes?: never;
      requesterContext?: string;
      /** The person the Oxy service acts for (ADR 0066); `userId` unless they operate it. */
      requesterId?: string;
    }
  | { userId: string; authority?: 'external'; scopes: string[] };

export interface OxyAuthRequest extends Request {
  userId?: string | null;
  user?: OxyRequestUser | null;
  accessToken?: string;
  sessionId?: string | null;
  /**
   * The Oxy device of a USER session, as Oxy's session validation answered it (never a header): every Oxy app
   * that joined the same shared device session (ADR 0029) carries the same one. `null` when the request is not a
   * user session or Oxy did not report it. Read it with {@link getOxyDeviceId}.
   */
  oxyDeviceId?: string | null;
  serviceApp?: OxyServiceAppContext;
  serviceActingAs?: OxyServiceActingAsContext;
  /**
   * Who acted, and as whom, on a USER session — read off the session row by the
   * Oxy API, never off a header. `null`/absent when the request is not a user
   * session or the API did not report it. Read it with {@link getOxyActor}.
   */
  oxyActor?: AccountActorChain | null;
  /**
   * Why the presented credential was refused, when one was and the request
   * still reached the handler (the optional path). Read it with
   * {@link getOxyAuthRefusal} — never put it in a response body.
   */
  oxyAuthRefusal?: OxyAuthRefusal;
  /**
   * What the person behind this request holds of this application's own
   * permissions, set by `middleware.requireAppPermission` once it admits the
   * request. Its `operatorId` is the human to record as the actor.
   */
  oxyAppPermissions?: OxyAppPermissions;
  /** Set by `middleware.requireAccountAccess` once it admits the request. */
  oxyAccountAccess?: OxyAccountAccess;
  /** Set by `middleware.requireApplicationAccess` once it admits the request. */
  oxyApplicationAccess?: OxyApplicationAccess;
}

export interface OxyAuthenticatedRequest extends OxyAuthRequest {
  userId: string;
  user: OxyRequestUser;
}

export interface OxyAuthMiddlewareOptions {
  /**
   * Options forwarded to `server.middleware.auth()`.
   * `optional` is forced to `true` by the composed helpers so route guards can
   * produce one consistent 401 shape.
   */
  auth?: AuthMiddlewareOptions;
}

function normalizeId(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : null;
}

function ensureUser(req: OxyAuthRequest, userId: string): OxyRequestUser {
  const existing = req.user;
  if (existing) {
    const user = {
      ...existing,
      id: normalizeId(existing.id) ?? normalizeId(existing._id) ?? userId,
    };
    req.user = user;
    return user;
  }

  const user = { id: userId };
  req.user = user;
  return user;
}

export function getOxyUserId(req: Request): string | null {
  const authReq = req as OxyAuthRequest;
  return (
    normalizeId(authReq.userId) ?? normalizeId(authReq.user?.id) ?? normalizeId(authReq.user?._id)
  );
}

/**
 * Who acted, and as whom, on this user session (issue #1520), or `null` when
 * the session authority did not report it.
 *
 * An audit records `actorAccountId` as the actor and `effectiveAccountId`
 * (equal to {@link getOxyUserId}) as the account spoken as. A bot acting with
 * nobody operating it is its own actor; a person acting as an organization or
 * a bot is the actor of a `delegated` chain. Never substitute the effective
 * account's owner for either: when this is `null`, record the actor as unknown.
 */
export function getOxyActor(req: Request): AccountActorChain | null {
  const actor = (req as OxyAuthRequest).oxyActor;
  if (!actor) return null;
  // Defence in depth: a chain that does not describe the authenticated
  // subject is not this request's chain.
  return actor.effectiveAccountId === getOxyUserId(req) ? actor : null;
}

/**
 * The Oxy device the request's USER session belongs to (ADR 0029's shared DeviceSession), or `null`: not a user
 * session, a service caller, or Oxy did not report one. Apps on one phone that share the device session share this
 * id; apps that do not (no shared host installed, another browser origin) each have their own.
 */
export function getOxyDeviceId(req: Request): string | null {
  const request = req as OxyAuthRequest;
  if (request.serviceApp || request.serviceActingAs || !getOxyUserId(req)) return null;
  return typeof request.oxyDeviceId === 'string' && request.oxyDeviceId !== ''
    ? request.oxyDeviceId
    : null;
}

export function isOxyAuthenticated(req: Request): req is OxyAuthenticatedRequest {
  return getOxyUserId(req) !== null;
}

/**
 * The principal a request is CHARGED to, and the identifiers a receipt needs.
 *
 * Every field is read from the verified service-token claim set. It is an
 * OBJECT, not a string, and that is the point: `getOxyUserId` returns a
 * `string | null`, so a delegated end-user id cannot be passed anywhere an
 * `OxyBillingPrincipal` is expected. The confusion ADR 0007 forbids —
 * attributing spend to the person a service is acting for rather than to the
 * service's own account — stops being a code-review question and becomes a
 * compile error.
 *
 * `scopes` are the effective scopes minted into the token (credential ∩
 * application). Nothing re-intersects them here.
 */
export interface OxyBillingPrincipal {
  /** `applications.owner_account_id` — the financially responsible account. */
  readonly accountId: string;
  readonly applicationId: string;
  readonly credentialId: string;
  readonly environment: OxyServiceEnvironment;
  readonly authority?: 'first_party' | 'external';
  readonly scopes?: readonly string[];
}

/**
 * The full canonical attribution of ADR 0007 for a request: the billing
 * principal PLUS the optional delegated end user.
 *
 * `delegatedUserId` is named for what it is. It answers "on whose behalf" and
 * is absent for a machine credential acting for itself — its absence is normal,
 * and nothing may synthesize one. If removing it would change what any account
 * is charged, the code reading it is wrong.
 */
export interface OxyRequestAttribution extends OxyBillingPrincipal {
  readonly delegatedUserId: string | null;
}

/**
 * The billing principal of a request, or `null` when the request carries no
 * verified service principal (an ordinary user session is not a billable
 * machine principal — its account is resolved from the account graph, not from
 * a token claim).
 *
 * Reads `req.serviceApp` and NOTHING else: not `req.userId`, not `req.user`,
 * not `req.serviceActingAs`. That exclusivity is the invariant this function
 * exists to hold, and `serviceTokenAttribution.test.ts` mutation-tests it.
 *
 * **It answers for the SERVICE-TOKEN lane only.** The API's machine-credential
 * lane (`oxy_sk_*`, issue #972 §2.3) resolves the same five facts into its own
 * `req.machineCredential`, deliberately never `req.serviceApp` — populating the
 * latter would hand a self-serve third-party credential the lane that only
 * platform-trusted applications may enter. So a machine-credential request has
 * no billing principal HERE and resolves `null`, which fails closed: the caller
 * must handle it, and `getRequiredOxyBillingPrincipal` throws rather than
 * charging anyone. One accessor answering for both lanes belongs to the public
 * inference edge that has to admit both, and it needs the machine principal's
 * shape to move into this package first.
 */
export function getOxyBillingPrincipal(req: Request): OxyBillingPrincipal | null {
  const serviceApp = (req as OxyAuthRequest).serviceApp;
  if (!serviceApp) {
    return null;
  }
  const accountId = normalizeId(serviceApp.ownerAccountId);
  const applicationId = normalizeId(serviceApp.appId);
  const credentialId = normalizeId(serviceApp.credentialId);
  if (!accountId || !applicationId || !credentialId) {
    return null;
  }
  return {
    accountId,
    applicationId,
    credentialId,
    environment: serviceApp.environment,
    ...(serviceApp.authority === 'first_party'
      ? { authority: 'first_party' as const }
      : {
          ...(serviceApp.authority === 'external' ? { authority: 'external' as const } : {}),
          scopes: serviceApp.scopes,
        }),
  };
}

/**
 * {@link getOxyBillingPrincipal}, throwing when the request has none. Use on
 * routes that have already required a service token.
 */
export function getRequiredOxyBillingPrincipal(req: Request): OxyBillingPrincipal {
  const principal = getOxyBillingPrincipal(req);
  if (!principal) {
    throw new Error('Request has no verified Oxy service principal');
  }
  return principal;
}

/**
 * The delegated end user of a service request, or `null`.
 *
 * Deliberately reads `req.serviceActingAs` — the grant-verified delegation —
 * and not `req.userId`, which on a non-service request is the caller's own
 * session identity and is not a delegation at all.
 */
export function getOxyDelegatedUserId(req: Request): string | null {
  return normalizeId((req as OxyAuthRequest).serviceActingAs?.userId);
}

/**
 * The whole attribution tuple for a service request: who pays, which
 * application and credential, and optionally on whose behalf.
 */
export function getOxyRequestAttribution(req: Request): OxyRequestAttribution | null {
  const principal = getOxyBillingPrincipal(req);
  if (!principal) {
    return null;
  }
  return { ...principal, delegatedUserId: getOxyDelegatedUserId(req) };
}

export function getRequiredOxyUserId(req: Request): string {
  const userId = getOxyUserId(req);
  if (!userId) {
    throw new Error('User not authenticated');
  }
  return userId;
}

/**
 * Why the credential on this request was refused, or `null` when none was
 * presented (or it was accepted).
 *
 * Set by `server.middleware.auth()` — including the `optional: true` mount the composed
 * helpers use, where a refusal otherwise leaves no trace: the request simply
 * arrives unauthenticated and the host answers its own generic 401. Hosts log
 * this beside their own 401; it is diagnostic and **must not be put into a
 * response body**, which is exactly what it is kept out of.
 */
export function getOxyAuthRefusal(req: Request): OxyAuthRefusal | null {
  return (req as OxyAuthRequest).oxyAuthRefusal ?? null;
}

export function requireOxyAuth(req: Request, res: Response, next: NextFunction): void {
  const userId = getOxyUserId(req);
  if (!userId) {
    // The body stays exactly as generic as it was. The LOG does not: this 401
    // is the one a caller sees when the optional resolver already refused a
    // real credential, and printing that code here is what turns "Homiio got
    // 401, Alia logged nothing" into one greppable line.
    const refusal = getOxyAuthRefusal(req);
    if (refusal) {
      logger.warn(`[oxy.auth] 401 after refusal ${refusal.code}: ${refusal.reason}`, {
        component: 'auth',
        method: 'requireOxyAuth',
        code: refusal.code,
        stage: refusal.stage,
        reason: refusal.reason,
      });
    }
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Authentication required',
    });
    return;
  }

  const authReq = req as OxyAuthRequest;
  authReq.userId = userId;
  ensureUser(authReq, userId);
  next();
}

/** What the composed helpers need of an `OxyServer`: its `middleware.auth`. */
export interface OxyAuthHost {
  readonly middleware: Pick<OxyMiddleware, 'auth'>;
}

export function createOptionalOxyAuth(
  oxy: OxyAuthHost,
  options: OxyAuthMiddlewareOptions = {},
): RequestHandler {
  const resolveSession = oxy.middleware.auth({
    ...options.auth,
    optional: true,
  }) as unknown as RequestHandler;

  return (req, res, next) => {
    if (getOxyUserId(req)) {
      next();
      return;
    }

    resolveSession(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      next();
    });
  };
}

export function createOxyAuthMiddleware(
  oxy: OxyAuthHost,
  options: OxyAuthMiddlewareOptions = {},
): RequestHandler {
  const resolveSession = createOptionalOxyAuth(oxy, options);

  return (req, res, next) => {
    if (getOxyUserId(req)) {
      requireOxyAuth(req, res, next);
      return;
    }

    resolveSession(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      requireOxyAuth(req, res, next);
    });
  };
}
