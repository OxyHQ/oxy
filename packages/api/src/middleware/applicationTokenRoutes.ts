/**
 * What a THIRD-PARTY application token may call: default deny.
 *
 * A third-party OAuth client's code exchange mints an ISOLATED session bound to
 * that application (`sessions.application_id`, `req.oxyToken.applicationId`,
 * `routes/auth.ts` `/oauth/token`). Its bearer authenticates as the person, so
 * before this table every route behind `authMiddleware` answered it as if the
 * person had called: a token the person approved for "basic profile" could move
 * money (`/wallet/transfer`, `/wallet/withdraw`), read billing and contacts, or
 * reach the staff routes when the person was staff.
 *
 * Now such a bearer reaches ONLY the routes listed here, and only while it holds
 * the route's scope. Everything else is `403 insufficient_scope`. A new route is
 * closed to third parties until someone declares it here, with the scope the
 * person consented to.
 *
 * WHO THIS APPLIES TO. A session whose `application_id` names an application
 * the registry does not trust. Oxy's own apps (`isTrustedApplication` from
 * `@oxy.so/contracts`) normally hold no such session: their code exchange joins
 * the shared device session, whose `application_id` is NULL. When one of them
 * does hold an application-bound session, the registry is re-read per request,
 * exactly as `requireFirstPartyDeviceAccess` does, and an active trusted
 * application is not scope-checked; demoting or suspending it locks it out on
 * the next request. A platform-minted application token (ADR 0058,
 * `req.oxyToken.host`) is minted only for a trusted application and rides the
 * shared session, so it is untouched too. The shared session, by far the
 * common case, costs no query.
 *
 * WHAT IS LISTED, and why. Production route metrics (30 days to 2026-12-02)
 * show no request from any third-party application token, so the list is the
 * surface built for third-party sessions, not a guess at traffic:
 *
 *  - signing out the session itself (the controller already limits an isolated
 *    session to itself), listing its own device (`GET /devices`, which shows an
 *    isolated session only itself), and asking which keys the person holds in
 *    the application itself (`/applications/:appId/roles/me`, which refuses any
 *    other application). These need only the sign-in: {@link SIGN_IN}.
 *  - the person's own account, `GET /users/me`: `user:read`. The SDK falls back
 *    to the `user` of the token response when it is refused.
 *  - the application's OWN profile of the person (`/app-profiles/self/users/:userId`):
 *    `profile:read` for the route; a write also needs the `profile:<field>:write` scope of
 *    each field it names, which the service checks per field. The person's own bearer only:
 *    the owner's view of every application (`/users/me/app-profiles`) stays closed.
 *  - the follow graph and the follow-target registry: the `follows:*` and
 *    `follow-targets:register` scopes their handlers check against the grant.
 *
 * `/auth/oauth/userinfo` is not here because it does not go through
 * `authMiddleware`: it validates the bearer itself and serves every grant.
 *
 * MATCHING. The request's ORIGINAL path, segment by segment, case-sensitive,
 * with `:name` matching one non-empty segment and one trailing slash ignored.
 * Anything that does not match exactly is refused, so a looser spelling Express
 * would still route (`/Wallet/transfer`, `//users/me`) can only fail closed.
 */

import { isTrustedApplication } from '@oxy.so/contracts';
import { eq } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { applications } from '../db/schema/applications';
import type { ApplicationScope } from '../utils/applicationScopes';
import type { AccessTokenIdentity } from '../utils/sessionUtils';

/**
 * The route needs nothing beyond the sign-in the person approved: every
 * third-party token holds it. Not an `ApplicationScope`, and never on a token.
 */
export const SIGN_IN = 'sign-in' as const;

export type ApplicationRouteScope = ApplicationScope | typeof SIGN_IN;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApplicationTokenRoute {
  method: Method;
  /** The full path as mounted in `server.ts`, `:name` for a parameter. */
  path: string;
  scope: ApplicationRouteScope;
}

export const APPLICATION_TOKEN_ROUTES: readonly ApplicationTokenRoute[] = [
  // The session itself (routes/session.ts; the controller refuses any other target).
  { method: 'POST', path: '/session/logout/:sessionId', scope: SIGN_IN },
  { method: 'POST', path: '/session/logout/:sessionId/:targetSessionId', scope: SIGN_IN },
  // Its own device (controllers/devices.controller.ts lists only this session).
  { method: 'GET', path: '/devices', scope: SIGN_IN },
  // The application's own keys (routes/applications.ts refuses another application).
  { method: 'GET', path: '/applications/:appId/roles/me', scope: SIGN_IN },

  // The person's own account (routes/users.ts).
  { method: 'GET', path: '/users/me', scope: 'user:read' },

  // The application's own profile of the person (routes/appProfiles.ts). The route reads
  // the profile; a write also names the per-field `profile:<field>:write` scopes, which
  // the service checks field by field (`appProfiles.service.ts`) because they depend on
  // the body.
  { method: 'GET', path: '/app-profiles/self/users/:userId', scope: 'profile:read' },
  { method: 'PATCH', path: '/app-profiles/self/users/:userId', scope: 'profile:read' },

  // The follow graph (routes/follows.v2.routes.ts). Each handler also checks the
  // grant, and asks for `follows:manage` when it acts on another application.
  { method: 'PUT', path: '/v2/follows/:targetId', scope: 'follows:write' },
  { method: 'GET', path: '/v2/follows/:targetId/status', scope: 'follows:read' },
  { method: 'DELETE', path: '/v2/follows/:relationshipId', scope: 'follows:write' },
  { method: 'PUT', path: '/v2/follows/:relationshipId/context', scope: 'follows:context:write' },
  { method: 'DELETE', path: '/v2/follows/:relationshipId/context', scope: 'follows:context:write' },
  { method: 'GET', path: '/v2/me/follows', scope: 'follows:read' },

  // The follow-target registry (routes/followRegistry.v2.routes.ts).
  { method: 'POST', path: '/v2/follow-targets/namespaces', scope: 'follow-targets:register' },
  {
    method: 'DELETE',
    path: '/v2/follow-targets/namespaces/:namespace',
    scope: 'follow-targets:register',
  },
  { method: 'POST', path: '/v2/follow-targets/kinds', scope: 'follow-targets:register' },
  { method: 'GET', path: '/v2/follow-targets/kinds', scope: 'follow-targets:register' },
  { method: 'GET', path: '/v2/follow-targets/kinds/:kind', scope: 'follow-targets:register' },
  { method: 'POST', path: '/v2/follow-targets', scope: 'follow-targets:register' },
];

/**
 * True for a bearer whose session is bound to one application (and is not a
 * platform application token). Whether that application is a THIRD party is the
 * registry's answer: {@link resolveApplicationTokenAccess}.
 */
export function isThirdPartyApplicationToken(
  token: AccessTokenIdentity | undefined | null,
): token is AccessTokenIdentity & { applicationId: string } {
  return Boolean(token?.applicationId) && !token?.host;
}

function splitPath(path: string): string[] | null {
  const trimmed = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  if (!trimmed.startsWith('/')) return null;
  const segments = trimmed.slice(1).split('/');
  return segments.some((segment) => segment.length === 0) ? null : segments;
}

const DECLARED = APPLICATION_TOKEN_ROUTES.map((route) => {
  const segments = splitPath(route.path);
  if (!segments) throw new Error(`Malformed application token route: ${route.path}`);
  return { ...route, segments };
});

function matches(pattern: readonly string[], actual: readonly string[]): boolean {
  if (pattern.length !== actual.length) return false;
  return pattern.every((segment, index) =>
    segment.startsWith(':') ? actual[index].length > 0 : segment === actual[index],
  );
}

/**
 * The scope the route needs, or `null` when no route is declared for this
 * method and path. `HEAD` is answered as `GET`, as Express routes it.
 */
export function requiredApplicationScope(
  method: string,
  path: string,
): ApplicationRouteScope | null {
  const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  const actual = splitPath(path);
  if (!actual) return null;
  // A literal segment beats a parameter (`/v2/follow-targets/kinds` over a
  // parameter in the same place), so the most literal match wins.
  let best: (typeof DECLARED)[number] | null = null;
  let bestLiterals = -1;
  for (const route of DECLARED) {
    if (route.method !== verb || !matches(route.segments, actual)) continue;
    const literals = route.segments.filter((segment) => !segment.startsWith(':')).length;
    if (literals > bestLiterals) {
      best = route;
      bestLiterals = literals;
    }
  }
  return best?.scope ?? null;
}

export type ApplicationTokenDecision =
  | { ok: true }
  | { ok: false; reason: 'route_not_declared' }
  | { ok: false; reason: 'scope_not_granted'; scope: ApplicationScope };

/**
 * Whether `token` may call `method path`. Every bearer that is not a
 * third-party application token passes; one that is passes only a declared
 * route whose scope it holds.
 */
export function decideApplicationTokenAccess(
  token: AccessTokenIdentity | undefined | null,
  method: string,
  path: string,
): ApplicationTokenDecision {
  if (!isThirdPartyApplicationToken(token)) return { ok: true };
  const scope = requiredApplicationScope(method, path);
  if (scope === null) return { ok: false, reason: 'route_not_declared' };
  if (scope === SIGN_IN || token.scopes.includes(scope)) return { ok: true };
  return { ok: false, reason: 'scope_not_granted', scope };
}

/** Whether the registry trusts `applicationId` right now: active and own (ADR 0049). */
async function isLiveTrustedApplication(applicationId: string): Promise<boolean> {
  const [app] = await getDb()
    .select({
      status: applications.status,
      type: applications.type,
      isOfficial: applications.isOfficial,
      isInternal: applications.isInternal,
    })
    .from(applications)
    .where(eq(applications.id, applicationId))
    .limit(1);
  return app !== undefined && app.status === 'active' && isTrustedApplication(app);
}

export type ApplicationTokenAccess =
  | { ok: true; thirdPartyApplicationId: string | null }
  | (Exclude<ApplicationTokenDecision, { ok: true }> & { thirdPartyApplicationId: string });

/**
 * {@link decideApplicationTokenAccess}, plus the registry: an application-bound
 * session of an ACTIVE, TRUSTED application is not scope-checked. The registry
 * is re-read on every application-bound request (one indexed lookup), never for
 * the shared session. `thirdPartyApplicationId` names the application whenever
 * the bearer is a third party's, allowed or not, for the guards behind
 * `authMiddleware` (`requireStaff`).
 */
export async function resolveApplicationTokenAccess(
  token: AccessTokenIdentity | undefined | null,
  method: string,
  path: string,
): Promise<ApplicationTokenAccess> {
  if (!isThirdPartyApplicationToken(token)) return { ok: true, thirdPartyApplicationId: null };
  const decision = decideApplicationTokenAccess(token, method, path);
  if (await isLiveTrustedApplication(token.applicationId)) {
    return { ok: true, thirdPartyApplicationId: null };
  }
  return { ...decision, thirdPartyApplicationId: token.applicationId };
}

/** The path a request was made to, without its query string. */
export function requestPathOf(req: { originalUrl?: string; url?: string }): string {
  const url = req.originalUrl ?? req.url ?? '';
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}
