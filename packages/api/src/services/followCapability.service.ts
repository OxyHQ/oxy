/**
 * Who is asking, and on what authority — resolved from the server's own records
 * rather than from anything the caller says.
 *
 * ## Two lanes (ADR 0049, ADR 0066)
 *
 * **First-party.** A person in one of Oxy's own apps holds the shared device
 * session (no application bound to it), and a first-party app never asks them
 * for permissions: their follow graph is theirs, and the app they use it in is
 * only context (whose per-application override to read and write). The same
 * holds for an application token a platform minted for an own app, and for an
 * Oxy service acting for a person (`actingFor`) on what its registry entry
 * declares (`oxy:follows`), which the route resolves and records before it gets
 * here. No grant, scope or consent is read on this lane.
 *
 * **External.** A third-party application holds an isolated session bound to
 * it. Its follow operations are authorised by the SUBJECT USER's revocable
 * grant (`app_grants`), scope by scope:
 *
 *   1. which application is acting  → `applicationId`
 *   2. what did the user grant it   → `scopes`, from a revocable `app_grants` row
 *
 * A body field would let any caller name any application, which is the exact
 * forgery #809 forbids. A header is no better. Both are inputs; authority has to
 * be derived.
 *
 * ## Where the application comes from
 *
 * An isolated session names its application on the session row
 * (`oxyToken.applicationId`). The shared session names none, so the context is
 * the own application whose registered web origin the browser sent (`Origin`,
 * which a page cannot set), else the application the session was authorized
 * through (`auth_sessions.authorized_session_id`). A shared session whose
 * newest authorization is a THIRD-PARTY application (a session from before
 * isolated sessions) keeps that application's grant lane: registry trust never
 * promotes an external authorization.
 */

import { and, desc, eq } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { appGrants } from '../db/schema/appGrants';
import { applicationWebOrigins } from '../db/schema/applicationRecognition';
import { applications } from '../db/schema/applications';
import { authSessions } from '../db/schema/authSessions';
import type { AuthRequest } from '../middleware/auth';
import { isFollowScope } from '../utils/applicationScopes';
import { isTrustedApplication } from '@oxy.so/contracts';

/** What a verified request is allowed to do on the user's follow graph. */
export interface FollowCapability {
  /**
   * `first_party`: the person in an Oxy app, or an Oxy service acting for them
   * on its declaration; no scopes apply. `external`: a third-party application
   * on the person's grant.
   */
  authority: 'first_party' | 'external';
  /** The user the follows belong to. Never taken from the request body. */
  userId: string;
  /**
   * The application whose context the operation runs in. NULL only on the
   * first-party lane when no own application can be told from the session
   * (signed in on Oxy itself, from a client that sends no `Origin`).
   */
  applicationId: string | null;
  /**
   * The grant the scopes came from (external lane only).
   *
   * Carried so a written relationship can record WHICH consent produced it —
   * #809's `created_by_grant_id` provenance — and so revoking that grant can be
   * traced to what it authorised.
   */
  grantId: string | null;
  /** Exactly what the user consented to (external lane). Empty on the first-party lane. */
  scopes: string[];
  /** The session the capability was derived from; empty for a service acting for a person. */
  sessionId: string;
}

/** The external lane's capability: always an application and the grant behind it. */
export interface GrantedFollowCapability extends FollowCapability {
  authority: 'external';
  applicationId: string;
  grantId: string;
}

/**
 * Why a request has no follow capability.
 *
 * Separated from "denied" on purpose: a caller that never delegated is a
 * different situation from one whose grant was revoked, and telling them apart
 * is what lets the API answer usefully instead of returning one opaque 403.
 */
export type FollowCapabilityDenial =
  /** The session was not created through an application authorization. */
  | 'no_application'
  /** The application exists but the user has granted it nothing. */
  | 'no_grant'
  /** The application was deleted, suspended, or is otherwise not active. */
  | 'application_inactive';

export type FollowCapabilityResult<C extends FollowCapability = FollowCapability> =
  { ok: true; capability: C } | { ok: false; reason: FollowCapabilityDenial };

/** The verified facts of a person's session the follow routes resolve from. */
export interface FollowSessionCaller {
  userId: string;
  sessionId: string;
  /** The application an isolated session is bound to (`oxyToken.applicationId`); NULL on the shared session. */
  sessionApplicationId: string | null;
  /** The application a platform-minted application token names (`oxyToken.host`, ADR 0058). */
  hostApplicationId: string | null;
  /** The browser's `Origin`, when one was sent. */
  origin: string | null;
}

/**
 * The caller behind a request `authMiddleware` verified, or `null` when it
 * carries no person's session.
 */
export function followSessionCallerOf(req: AuthRequest): FollowSessionCaller | null {
  const userId = req.user?.id;
  const sessionId = req.sessionId;
  if (!userId || !sessionId) return null;
  const { origin } = req.headers;
  return {
    userId,
    sessionId,
    sessionApplicationId: req.oxyToken?.applicationId ?? null,
    hostApplicationId: req.oxyToken?.host?.applicationId ?? null,
    origin: typeof origin === 'string' && origin ? origin : null,
  };
}

type ApplicationTrust = Parameters<typeof isTrustedApplication>[0] & { id: string; status: string };

async function loadApplication(applicationId: string): Promise<ApplicationTrust | null> {
  const [row] = await getDb()
    .select({
      id: applications.id,
      status: applications.status,
      type: applications.type,
      isOfficial: applications.isOfficial,
      isInternal: applications.isInternal,
    })
    .from(applications)
    .where(eq(applications.id, applicationId))
    .limit(1);
  return row ?? null;
}

function isLiveOwnApplication(app: ApplicationTrust | null): app is ApplicationTrust {
  return app !== null && app.status === 'active' && isTrustedApplication(app);
}

/** The live own application that registered this exact web origin, if any. */
async function ownApplicationForOrigin(origin: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ applicationId: applicationWebOrigins.applicationId })
    .from(applicationWebOrigins)
    .where(eq(applicationWebOrigins.origin, origin))
    .limit(1);
  if (!row) return null;
  return isLiveOwnApplication(await loadApplication(row.applicationId)) ? row.applicationId : null;
}

/** The first-party lane: the person's own graph, in this application's context. */
export function firstPartyFollowCapability(
  userId: string,
  applicationId: string | null,
  sessionId = '',
): FollowCapability {
  return { authority: 'first_party', userId, applicationId, grantId: null, scopes: [], sessionId };
}

/**
 * Resolve the capability behind a person's verified session: the first-party
 * lane for Oxy's own apps, the grant lane for a third-party application.
 */
export async function resolveSessionFollowCapability(
  caller: FollowSessionCaller,
): Promise<FollowCapabilityResult> {
  const { userId, sessionId } = caller;

  // An isolated session is one application's, and only a third party gets one.
  // Its grant decides, whatever the registry says now: trust can revoke an
  // external authorization, never promote it.
  if (caller.sessionApplicationId) {
    return grantedCapability(userId, sessionId, caller.sessionApplicationId);
  }

  // An application token (ADR 0058) names its application; an own one is
  // first-party, any other keeps its grant.
  if (caller.hostApplicationId) {
    const app = await loadApplication(caller.hostApplicationId);
    if (isLiveOwnApplication(app)) {
      return { ok: true, capability: firstPartyFollowCapability(userId, app.id, sessionId) };
    }
    return grantedCapability(userId, sessionId, caller.hostApplicationId);
  }

  // The shared device session: a person in an Oxy app.
  const authorizationApplicationId = await authorizedApplicationId(userId, sessionId);
  let authorizationContext: string | null = null;
  if (authorizationApplicationId) {
    const app = await loadApplication(authorizationApplicationId);
    if (!app || !isTrustedApplication(app)) {
      return grantedCapability(userId, sessionId, authorizationApplicationId);
    }
    if (isLiveOwnApplication(app)) authorizationContext = app.id;
  }
  const originContext = caller.origin ? await ownApplicationForOrigin(caller.origin) : null;
  return {
    ok: true,
    capability: firstPartyFollowCapability(
      userId,
      originContext ?? authorizationContext,
      sessionId,
    ),
  };
}

/** The application the newest authorization of this session names, if any. */
async function authorizedApplicationId(userId: string, sessionId: string): Promise<string | null> {
  const [authorization] = await getDb()
    .select({ applicationId: authSessions.applicationId })
    .from(authSessions)
    .where(
      and(
        eq(authSessions.authorizedSessionId, sessionId),
        eq(authSessions.authorizedUserId, userId),
      ),
    )
    .orderBy(desc(authSessions.updatedAt))
    .limit(1);
  return authorization?.applicationId ?? null;
}

/**
 * Resolve the GRANT lane behind an authenticated session: the application the
 * session was authorized through, and what the user granted it. The follow
 * registry (`/v2/follow-targets`) authorizes on this; a person's own follow
 * operations go through {@link resolveSessionFollowCapability}.
 *
 * `sessionId` must already have been verified by the auth middleware; this
 * function trusts it to name a session and nothing more.
 *
 * The newest authorization wins when a session has several. Re-authorizing is
 * how an application asks for more, so the latest row is the one describing what
 * the user most recently agreed to.
 */
export async function resolveFollowCapability(
  userId: string,
  sessionId: string,
): Promise<FollowCapabilityResult<GrantedFollowCapability>> {
  const applicationId = await authorizedApplicationId(userId, sessionId);
  if (!applicationId) {
    return { ok: false, reason: 'no_application' };
  }
  return grantedCapability(userId, sessionId, applicationId);
}

async function grantedCapability(
  userId: string,
  sessionId: string,
  applicationId: string,
): Promise<FollowCapabilityResult<GrantedFollowCapability>> {
  const db = getDb();

  // An application that is no longer active cannot act, whatever it was granted
  // once. Checked here rather than assumed from the grant's existence: a grant
  // outlives a suspension, and it should — suspending an app must not delete the
  // user's record of having authorized it.
  const [application] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.status, 'active')))
    .limit(1);

  if (!application) {
    return { ok: false, reason: 'application_inactive' };
  }

  const [grant] = await db
    .select({ id: appGrants.id, scopes: appGrants.scopes })
    .from(appGrants)
    .where(and(eq(appGrants.userId, userId), eq(appGrants.applicationId, application.id)))
    .limit(1);

  // No grant row means no standing consent, and that is the whole answer — there
  // is deliberately no fallback to what the application is *allowed* to request.
  // `applications.scopes` is the app's ceiling, not the user's decision, and
  // reading it here would reintroduce the bypass #809 exists to close.
  if (!grant) {
    return { ok: false, reason: 'no_grant' };
  }

  return {
    ok: true,
    capability: {
      authority: 'external',
      userId,
      applicationId: application.id,
      grantId: grant.id,
      scopes: grant.scopes ?? [],
      sessionId,
    },
  };
}

/**
 * Whether a capability carries a specific scope.
 *
 * Consent-required scopes get no special case here on purpose. Their special
 * treatment happens once, at the consent screen, where the user is asked; by the
 * time a grant exists they are ordinary granted scopes. Re-checking "was this
 * consent-required?" at enforcement time would be asking a question whose answer
 * is already recorded, and giving it two homes is how the two drift apart.
 */
export function capabilityHasScope(capability: FollowCapability, scope: string): boolean {
  return capability.scopes.includes(scope);
}

/**
 * A follow scope the caller does NOT hold, or `null` when it holds them all.
 *
 * Returns the missing scope rather than a boolean so the API can name it: "this
 * app has not been granted permission to change who you follow" is actionable,
 * and a 403 with no subject is not.
 */
export function missingFollowScope(
  capability: FollowCapability,
  required: readonly string[],
): string | null {
  // Scopes are for third parties: Oxy's own apps never hold or need one.
  if (capability.authority === 'first_party') return null;
  for (const scope of required) {
    if (!capabilityHasScope(capability, scope)) return scope;
  }
  return null;
}

/**
 * Guard against a required-scope list that names something outside the follow
 * family — a typo, or a scope from another domain reaching this authorization
 * path by accident.
 *
 * Exported for the routes to assert their own constants at module load, so the
 * mistake surfaces at boot rather than as a permanently-denied request.
 *
 * Asks {@link isFollowScope}, not `isUserConsentRequiredScope`. The two sets
 * were identical when this was written and are not any more — every follow scope
 * is consent-required, but not every consent-required scope is a follow scope.
 * Asking the wider question would let a scope from another domain through this
 * guard while the guard still read as if it checked something.
 */
export function assertFollowScopes(required: readonly string[]): void {
  for (const scope of required) {
    if (!isFollowScope(scope)) {
      throw new Error(
        `${scope} is not a follow scope; follow authorization must not be used to gate it`,
      );
    }
  }
}
