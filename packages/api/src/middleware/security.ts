import jwt from 'jsonwebtoken';
import type { NamedRouteParams } from '../types/routeParams';
import slowDown from 'express-slow-down';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import type { AuthRequest } from './auth';
import { SERVICE_TOKEN_AUDIENCES } from '../config/serviceTokenAudiences';
import { verifyServiceToken } from './serviceToken';
import { hashedIpKey } from '../utils/ipKey';
import { rateLimit } from './rateLimiter';
import { getRedisClient } from '../config/redis';

const isProd = process.env.NODE_ENV !== 'development';

/**
 * Paths hit ONLY by the first-party IdP worker (auth.oxy.so) server-to-server,
 * never by a browser directly:
 *   - GET  /session/validate/:id    (worker: fetchUserFromAPI / validateSession)
 *
 * The IdP worker fans EVERY user's session flow through this, from a small pool
 * of shared Cloudflare egress IPs. Subjecting it to the per-IP browser budget
 * (rl:general 1000/15min) lets normal multi-user traffic exhaust the budget on
 * one worker IP → 429 → the IdP fails closed → RP auth guards re-bounce and
 * amplify the load. These are trusted infrastructure calls, NOT browser traffic,
 * so they are excluded from the general per-IP limiter and capped instead by
 * their own dedicated route limiter (idpServiceLimiter for `/session/validate/`).
 *
 * MOUNT-ORDER INVARIANT: the general `rateLimiter` skips these paths, so any
 * path listed here MUST carry its OWN dedicated limiter at its route. Adding a
 * path here without a route-level limiter would leave it entirely unthrottled.
 * `/session/validate-header/` is NOT matched — it is bearer-cross-checked and
 * keyed per subject; see {@link isSessionHeaderValidationPath}.
 */
export function isIdpServiceToServicePath(path: string): boolean {
  return path.startsWith('/session/validate/');
}

/**
 * `GET /session/validate-header/:id` — the bearer a relying app's request
 * carried, cross-checked against its session. `@oxy.so/core`'s auth middleware
 * makes this call for EVERY authenticated request the app serves (ADR 0041), so
 * under `rl:general` (1000/15min) and `slowDown` (100/15min) — both keyed by
 * the same subject — a reader browsing an app would spend their own budget on
 * the app's validations and then pay 500ms on every request, here and to the
 * app. It is excluded from both; the route applies separate legacy and opt-in
 * live budgets via {@link sessionHeaderValidationBudget}.
 */
export function isSessionHeaderValidationPath(path: string): boolean {
  return path.startsWith('/session/validate-header/');
}

/**
 * Paths hit ONLY by relying-app backends server-to-server via a `federation:write`
 * service token, never by a browser directly — the federation sign-on-behalf
 * surface:
 *   - POST /federation/sign            (HTTP-Signature signing on behalf)
 *   - GET  /federation/public-key/:u   (publish an actor's public key block)
 *   - POST /federation/follow          (mirror a remote follow into the graph)
 *
 * Every route under `/federation/` is gated by `serviceAuthMiddleware`, so the
 * whole prefix is service-to-service. A relying app (e.g. Mention) fans ALL of
 * its outbound ActivityPub signing through a SINGLE NAT egress IP — an outbox
 * backfill or a large delivery fan-out legitimately signs tens of thousands of
 * requests in a burst. Subjecting that to the per-IP browser budget
 * (`rl:general`, 1000/15min) exhausts the shared budget in seconds → 429 → ALL
 * of that app's federation signing (and every other oxy-api call from the same
 * IP) fails intermittently, silently degrading outbound federation. So these
 * paths are excluded from the general per-IP limiter (and the slowDown latency
 * penalty) and capped instead by their own dedicated high-ceiling limiter
 * (`federationServiceLimiter`).
 *
 * MOUNT-ORDER INVARIANT: the general `rateLimiter` skips these paths, so the
 * `/federation` mount MUST carry `federationServiceLimiter` (it does, in
 * server.ts). Adding a path here without that dedicated limiter would leave it
 * entirely unthrottled.
 */
export function isFederationServiceToServicePath(path: string): boolean {
  return path.startsWith('/federation/');
}

/**
 * The service-token MINT: `POST /auth/service-token` (key pair) and the ADR 0026
 * workload pair under `/auth/service-token/workload`.
 *
 * Every Oxy service mints from the cluster's ONE NAT egress address, and a mint
 * carries no bearer yet, so every per-address budget it passes through was the
 * whole estate's: `rl:general` (1000/15min), `rl:auth` (300/15min) and the
 * mint's own. A service whose hourly token expired during another service's
 * deploy was refused its next token, and every call it made after that failed.
 * Seen on Alia: chat turns and its deploy readiness gate failed with the SDK
 * HTTP client's `HTTP 429: Too Many Requests` — the shape a mint refusal takes
 * (the inference client names its own errors) — and nothing in Oxy's logs,
 * because a limiter refusal is not logged.
 *
 * So these paths are excluded from the shared per-address limiters and the
 * slowDown penalty, and each mint route carries its OWN budgets instead: the key
 * pair is charged to its credential once the secret is verified, plus a flood
 * ceiling per address, and the workload pair to its fleet-sized address ceiling.
 *
 * MOUNT-ORDER INVARIANT: `rl:general`, `rl:auth` and `slowDown` skip these
 * paths, so every route matched here MUST carry its own limiter in
 * `routes/auth.ts` (`serviceTokenLimiter` + `serviceTokenAddressLimiter`,
 * `workloadTokenLimiter`). A new route under this prefix without one would be
 * unthrottled.
 */
export function isServiceTokenMintPath(path: string): boolean {
  return path === '/auth/service-token' || path.startsWith('/auth/service-token/');
}

/**
 * Paths whose URL itself is the credential and whose traffic is machine-paced
 * (ADR 0043 stage 4c):
 *   - `/assets/streams/<sessionId>.<secret>/…` — a play session's playlists,
 *     segments and key: a player fetches a segment every few seconds, and many
 *     listeners share one NAT address;
 *   - `/assets/recording-ingest/…` — a recording target's S3-compatible ingest,
 *     written by a LiveKit egress in 5 MiB parts, several at a time.
 * Charged to the per-address browser budget (`rl:general`, 1000/15min) and the
 * slowDown penalty (500 ms after 100), a single podcast episode would stall
 * after a few minutes and a recording would upload at a crawl.
 *
 * MOUNT-ORDER INVARIANT: `rl:general` and `slowDown` skip these paths, so each
 * route matched here MUST carry its own limiters — a per-address flood ceiling
 * and a per-session (per-target) budget — in `routes/assets.ts` /
 * `routes/recordingIngest.ts`. Both forms, with and without the `/api` prefix,
 * are matched: the prefix is stripped after the global limiters run.
 */
export function isCapabilityUrlPath(path: string): boolean {
  const stripped = path.startsWith('/api/') ? path.slice(4) : path;
  return (
    stripped.startsWith('/assets/streams/') || stripped.startsWith('/assets/recording-ingest/')
  );
}

/**
 * The public by-id resolver, `GET /cdn/:id` — the origin behind
 * `cloud.oxy.so/<fileId>?variant=` (ADR 0047). It answers a cacheable 302 for a
 * PUBLIC, active file and 404 for anything else: no auth, no bytes, one row read.
 *
 * Every avatar and media id a page shows is resolved here on a miss in the
 * Worker's edge cache, so a single page view is dozens of resolves. Charged to
 * the general application budget (`rl:general`, 1000/15min) and the slowDown
 * penalty (500 ms after 100), images spent the budget a visitor's API calls
 * need, and every resolve past the hundredth paid half a second. Worse, the
 * Worker's subrequests carried no visitor address, so all of them were ONE
 * anonymous client: on 2026-11-04 that one bucket ran dry and every avatar on
 * mention.earth answered `429 Too many requests` until the window rolled.
 *
 * The Worker now names the visitor (`workers/cloud/src/visitor.ts`), so `req.ip`
 * is the visitor here by the same `oxyTrustProxy` rule as any browser request,
 * and this surface carries its own per-address budget ({@link cdnResolverLimiter}).
 * Both forms, with and without the `/api` prefix, are matched: the prefix is
 * stripped after the global limiters run.
 *
 * MOUNT-ORDER INVARIANT: `rl:general` and `slowDown` skip these paths, so the
 * `/cdn` mount MUST carry `cdnResolverLimiter` (it does, in server.ts).
 */
export function isCdnResolverPath(path: string): boolean {
  const stripped = path.startsWith('/api/') ? path.slice(4) : path;
  return stripped.startsWith('/cdn/');
}

/**
 * The public OAuth client metadata read, `GET /auth/oauth/client/:clientId`.
 *
 * Every Oxy web app reads it on each page load, and every browser reads it
 * again after a deploy. It needs no auth, writes nothing, and answers
 * cacheable metadata or a generic 404. A `client_id` is a public identifier
 * (`publicIdentifierNotASecret.test.ts`), so a guess learns nothing that the
 * app's own bundle does not already ship. Under `slowDown`, every read from an
 * address or account that passed 100 requests in the window waited 500 ms
 * before the handler ran. The handler itself takes about 5 ms. That is the same
 * latency penalty `isCdnResolverPath` was taken out of.
 *
 * Only `slowDown` skips it. The general budget (`rl:general`) still counts it.
 * Both forms, with and without the `/api` prefix, are matched, because the
 * prefix is stripped after the global limiters run.
 *
 * MOUNT-ORDER INVARIANT: the route MUST keep its own per-address limiters:
 * `authRateLimiter` on the `/auth` mount (server.ts) and
 * `oauthClientLookupLimiter` on the route (`routes/auth.ts`). Both are counted in
 * the shared store, so they bound it across tasks, unlike the in-memory slowDown.
 */
export function isPublicClientMetadataPath(method: string, path: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  const stripped = path.startsWith('/api/') ? path.slice(4) : path;
  const prefix = '/auth/oauth/client/';
  if (!stripped.startsWith(prefix)) return false;
  const clientId = stripped.slice(prefix.length);
  return clientId.length > 0 && !clientId.includes('/');
}

/**
 * The Cloudflare Email Routing webhook, `POST /email/inbound`, posted by
 * `workers/email-inbound` — a machine caller with no visitor behind it, so it
 * has no address of its own to be charged to: its subrequests leave through a
 * Cloudflare Worker address (for a subrequest from outside the API's zone,
 * Cloudflare reports one constant, `2a06:98c0:3600::103`, for every Worker on
 * the internet). Under `rl:general` and `slowDown` its deliveries shared one
 * anonymous per-address bucket with whatever else arrived from there, and a
 * 429 there deferred everyone's mail.
 *
 * MOUNT-ORDER INVARIANT: in server.ts, both forms of this path pass
 * `verifyEmailInboundWebhookSecret` and then `inboundRateLimit` (per recipient,
 * plus a platform backstop) BEFORE the global limiters run, so a request that
 * reaches them here has already been authenticated and charged to its own
 * budgets. Removing that earlier mount would leave this path unthrottled.
 */
export function isEmailInboundWebhookPath(path: string): boolean {
  const stripped = path.startsWith('/api/') ? path.slice(4) : path;
  return stripped === '/email/inbound' || stripped.startsWith('/email/inbound/');
}

/**
 * NOTE — the token-gated BULK-PATH exemption that used to live here
 * (`SERVICE_TO_SERVICE_BULK_PATHS` + `isServiceToServiceBulkRequest`) is gone,
 * subsumed by {@link isFirstPartyServiceRequest}: a valid service credential is
 * now exempt from the per-IP browser budget on EVERY path and charged to its own
 * per-credential budget instead, so an exact-path allow-list that had to be kept
 * in sync by hand (and twice was not — see the `/assets/service/by-ids` note in
 * the history) no longer decides whether real service traffic gets throttled.
 * The route-level service limiters it pointed at are unchanged and remain the
 * tighter per-surface ceilings.
 */

/**
 * Cache slot for {@link servicePrincipal}. Four limiters ask the same question of
 * the same request, and the answer is a JWT signature verification — memoised per
 * request so it is computed at most once, and on the request object rather than
 * in a module map so it cannot outlive the request or leak across them.
 */
const SERVICE_PRINCIPAL = Symbol('oxy.rateLimit.servicePrincipal');

interface RequestWithServicePrincipal extends Request<NamedRouteParams> {
  [SERVICE_PRINCIPAL]?: { payload: ReturnType<typeof verifyServiceToken> };
}

/**
 * A token verified as a service credential Oxy minted for ANY of its audiences.
 *
 * Who is calling is what a rate limit keys on; which routes the token may use
 * is each route's own check. Kaana's workload calls `/internal/kaana/v1` with
 * a token for `oxy-api:kaana-control` (Kaana ADR 0002): read as `oxy-api` only,
 * it was not a service request, so every grant for every Kaana caller fell into
 * the shared per-IP browser budget, one application's embeddings burst spent
 * it, and Oxy answered every other grant — voice calls included — with 429.
 * A user or garbage token is refused at the first attempt (not EdDSA), so only
 * service tokens ever pay for a second audience.
 */
function verifiedForAnyAudience(token: string): ReturnType<typeof verifyServiceToken> {
  let first: ReturnType<typeof verifyServiceToken> | undefined;
  for (const audience of SERVICE_TOKEN_AUDIENCES) {
    const verification = verifyServiceToken(token, audience);
    if (verification.ok || verification.reason !== 'invalid') return verification;
    first ??= verification;
  }
  return first ?? { ok: false, reason: 'invalid' };
}

/**
 * The verified SERVICE principal behind this request, or `undefined` for a
 * browser, an anonymous caller, a user session, or an invalid/expired token.
 *
 * This is a rate-limiting question only: it names the credential a budget should
 * be charged to. AUTHORISATION still belongs to `serviceAuthMiddleware` at the
 * route, which verifies the same token again through the same single source of
 * truth and checks its scopes. Nothing here grants access.
 */
function servicePrincipal(req: Request): { appId: string } | undefined {
  const cached = (req as RequestWithServicePrincipal)[SERVICE_PRINCIPAL];
  if (cached) {
    return cached.payload.ok ? { appId: cached.payload.payload.appId } : undefined;
  }

  const authHeader = req.headers.authorization;
  const verification = authHeader?.startsWith('Bearer ')
    ? verifiedForAnyAudience(authHeader.slice('Bearer '.length))
    : ({ ok: false, reason: 'invalid' } as ReturnType<typeof verifyServiceToken>);
  (req as RequestWithServicePrincipal)[SERVICE_PRINCIPAL] = { payload: verification };
  return verification.ok ? { appId: verification.payload.appId } : undefined;
}

/** Cache slot for {@link userPrincipal}; see {@link SERVICE_PRINCIPAL}. */
const USER_PRINCIPAL = Symbol('oxy.rateLimit.userPrincipal');

interface RequestWithUserPrincipal extends Request<NamedRouteParams> {
  [USER_PRINCIPAL]?: { userId?: string; clientId?: string; expiresAt?: number };
}

/**
 * The SESSION SUBJECT behind this request, from a locally verified access
 * token, or `undefined` for an anonymous caller, a service token, or a token
 * that does not verify.
 *
 * WHY THE LIMITER RESOLVES THIS ITSELF — the per-IP budget has no per-account
 * attribution, and a relying app's backend reads on its users' behalf from ONE
 * NAT egress IP. So thousands of signed-in readers share one 1000/15min bucket,
 * and the app's normal traffic 429s itself: measured on Mention, whose feed
 * privacy reads (which fail closed) turned those 429s into 500s for readers.
 * Keying an authenticated request by its SUBJECT is what makes the budget mean
 * "this account's traffic" wherever it enters from.
 *
 * Signature + expiry only, and NO session lookup: this decides whose budget to
 * charge, never what the caller may do. `authMiddleware` still validates the
 * session for authorisation, and a forged token verifies as nothing here, so it
 * falls back to the per-IP key rather than minting itself a fresh bucket.
 * `sessionId` is required because that is what a real Oxy access token carries
 * (`authMiddleware` rejects a token without it), so a decorative JWT cannot buy
 * its own bucket either.
 */
function userPrincipal(req: Request): string | undefined {
  return verifiedSession(req).userId;
}

function verifiedSession(req: Request): { userId?: string; clientId?: string; expiresAt?: number } {
  const cached = (req as RequestWithUserPrincipal)[USER_PRINCIPAL];
  if (cached) return cached;

  const resolve = (): { userId?: string; clientId?: string; expiresAt?: number } => {
    const secret = process.env.ACCESS_TOKEN_SECRET;
    const authHeader = req.headers.authorization;
    if (!secret || !authHeader?.startsWith('Bearer ')) return {};
    try {
      const decoded = jwt.verify(authHeader.slice('Bearer '.length), secret);
      if (typeof decoded !== 'object' || decoded === null) return {};
      const claims = decoded as {
        sessionId?: unknown;
        userId?: unknown;
        id?: unknown;
        _id?: unknown;
        azp?: unknown;
        exp?: unknown;
      };
      if (typeof claims.sessionId !== 'string' || claims.sessionId.length === 0) return {};
      const clientId =
        typeof claims.azp === 'string' && claims.azp.length > 0 ? claims.azp : undefined;
      const expiresAt =
        typeof claims.exp === 'number' && Number.isFinite(claims.exp) ? claims.exp : undefined;
      for (const candidate of [claims.userId, claims.id, claims._id]) {
        if (typeof candidate === 'string' && candidate.length > 0) {
          return { userId: candidate, clientId, expiresAt };
        }
      }
      return {};
    } catch {
      return {};
    }
  };

  const session = resolve();
  (req as RequestWithUserPrincipal)[USER_PRINCIPAL] = session;
  return session;
}

/**
 * WHICH APPLICATION a request came from, as metrics labels.
 *
 * `caller` is `service:<appId>` for a verified service token, `session` for a
 * user session and `anonymous` otherwise; `client` is the registered client a
 * session is bound to (`azp`). Every value comes from a verified credential, so
 * a caller cannot mint new ones. `caller` is small enough to be a billed
 * CloudWatch dimension (one value per service application); `client` grows with
 * every registered app and so stays a log property. Both caches above are
 * reused, so a request a limiter already resolved costs nothing more.
 */
export function requestCaller(req: Request): { caller: string; client?: string } {
  const service = servicePrincipal(req);
  if (service) return { caller: `service:${service.appId}` };
  const session = verifiedSession(req);
  if (!session.userId) return { caller: 'anonymous' };
  return session.clientId ? { caller: 'session', client: session.clientId } : { caller: 'session' };
}

/**
 * Charge an authenticated request to its SUBJECT and everything else to its IP.
 *
 * The `usr:` prefix keeps the two key spaces apart — {@link hashedIpKey} answers
 * 24 hex characters, so no account id can ever collide with an IP bucket.
 */
function subjectOrIpKey(req: Request): string {
  const userId = userPrincipal(req);
  return userId ? `usr:${userId}` : hashedIpKey(req);
}

/**
 * A first-party SERVICE credential is infrastructure, not a browser.
 *
 * A relying app's backend fans EVERY one of its signed-in users' server-side
 * reads through ONE NAT egress IP, and every app in the cluster shares that IP.
 * Under the per-IP browser budget (`rl:general`, 1000/15min) that pool is spent
 * by normal multi-user traffic in seconds, and then EVERY app's calls start
 * failing at once — which is not a rate limit doing its job, it is one app's
 * traffic becoming another app's outage. It was measured: Mention's sitemap and
 * record-signing traffic exhausted the shared budget, and the 429s landed on its
 * feed's privacy reads, which fail closed, so readers got 500s.
 *
 * So service traffic is charged to the CREDENTIAL that made it
 * ({@link serviceCredentialLimiter}) rather than to whatever IP it left through:
 * one app's burst is bounded without touching any other app, and a per-IP pool
 * shared by unrelated services stops existing.
 *
 * Within an application, each workload surface has its own budget
 * ({@link ServiceWorkloadSurface}), so one kind of traffic cannot starve another.
 *
 * MOUNT-ORDER INVARIANT: `rl:general` and `slowDown` skip these requests, so
 * `serviceCredentialLimiter` MUST stay mounted globally, immediately alongside
 * them in server.ts, and `federationServiceLimiter` on the `/federation` mount:
 * between them they are the only ceiling this traffic has left. The other
 * route-level service limiters (`assetServiceLookupLimiter`, …) remain tighter
 * budgets on top; each has its own Redis prefix, so nothing double-counts.
 */
export function isFirstPartyServiceRequest(req: Request): boolean {
  return servicePrincipal(req) !== undefined;
}

/**
 * The workload surfaces a service application's traffic is budgeted by, one
 * budget per application per surface.
 *
 * One application's calls are not one workload. Mention's backend, for one,
 * reaches Oxy with the same `appId` for signed-out reads, outbound ActivityPub
 * signing, the actor key lookups remote servers trigger when they verify those
 * signatures, and its MCP server's token introspection. With ONE budget per
 * application, a delivery fan-out spent what profile reads and MCP sign-in
 * needed, and starving the key lookups failed the very deliveries it was
 * signing. A surface here is a class of work that fails independently:
 *
 *   - `federation-signing` — `/federation/*` writes: signing on an actor's
 *     behalf and mirroring the graph (follows, moves, deletions, purges). Paced
 *     by the application's outbox: backfills and delivery fan-outs.
 *   - `federation-lookup` — `/federation/public-key/*` and
 *     `/federation/identities/*`: read-only, paced by REMOTE servers fetching
 *     actors and by identity resolution, not by the outbox.
 *   - `auth` — `/auth/*`: token introspection and the other auth calls a
 *     backend makes per client request; when it fails, every signed-in or MCP
 *     call the application serves fails with it.
 *   - `profile-lookup` — `GET /profiles/username/*`: one profile by its handle,
 *     a database read. Paced by who opens the application's public profile and
 *     post pages, crawlers included: on 2026-12-01 one fetched ~12,700 of
 *     Mention's profile pages in 2.5 minutes, each a lookup, on the budget
 *     Mention's feeds, hydration and media share. Over 2026-11-24..12-01 these
 *     were ~18% of Mention's `api` calls (2.49M of ~14M); at most 1,025 a
 *     minute and 10,322 in 15 minutes. Discovery (`/profiles/resolve`, which
 *     can fetch a remote server) and search stay on `api`.
 *   - `api` — everything else: reads and writes on behalf of users or of an
 *     anonymous visitor.
 *
 * A new surface belongs here only when its traffic is paced by something other
 * than an existing one's, and it can starve or be starved by it.
 */
export type ServiceWorkloadSurface =
  | 'federation-signing'
  | 'federation-lookup'
  | 'auth'
  | 'profile-lookup'
  | 'api';

/** Which {@link ServiceWorkloadSurface} a request path belongs to, `/api` prefix or not. */
export function serviceWorkloadSurface(path: string): ServiceWorkloadSurface {
  const stripped = path.startsWith('/api/') ? path.slice(4) : path;
  if (isFederationServiceToServicePath(stripped)) {
    return stripped.startsWith('/federation/public-key/') ||
      stripped.startsWith('/federation/identities/')
      ? 'federation-lookup'
      : 'federation-signing';
  }
  if (stripped.startsWith('/auth/')) return 'auth';
  if (stripped.startsWith('/profiles/username/')) return 'profile-lookup';
  return 'api';
}

/**
 * The budget key of a service request, `<appId>:<surface>`; the hashed address
 * for anything that is not a verified service credential.
 *
 * Keyed by `appId`, NOT by credential id: rotating a credential must not hand
 * the same application a second budget. The full path is `baseUrl + path`, so
 * the answer is the same whether the limiter is mounted globally or on a router.
 */
function serviceBudgetKey(req: Request): string {
  const service = servicePrincipal(req);
  if (!service) return hashedIpKey(req);
  return `${service.appId}:${requestSurface(req)}`;
}

function requestSurface(req: Request): ServiceWorkloadSurface {
  return serviceWorkloadSurface(`${req.baseUrl}${req.path}`);
}

/**
 * Per-APPLICATION, per-SURFACE budget for what a service token does, keyed by
 * {@link serviceBudgetKey}.
 *
 * Each surface gets the ceiling the whole application used to share: 60000 /
 * 15 min ≈ 66 req/s sustained, sized like the federation signing budget (a
 * whole application's outbound delivery through one credential). For
 * `profile-lookup` that is ~5.8x Mention's busiest 15 minutes (10,322) and
 * ~3.9x its busiest minute (1,025) held for 15. A runaway loop or a
 * compromised credential is still bounded, and bounded to the application that
 * owns it and to the surface it is flooding; the
 * application's ceiling across all of its surfaces is the sum.
 *
 * The federation surfaces are budgeted at the `/federation` mount instead
 * ({@link federationServiceLimiter}, same key, same ceiling), because that
 * limiter must also run BEFORE `serviceAuthMiddleware` to bound unauthenticated
 * floods. Skipping them here keeps every service request on exactly one budget.
 */
const serviceCredentialLimiter = rateLimit({
  prefix: 'rl:service:credential:',
  windowMs: 15 * 60 * 1000,
  max: isProd ? 60000 : 120000,
  message: 'Too many requests for this service credential, please slow down.',
  keyGenerator: serviceBudgetKey,
  skip: (req: Request) => {
    if (!isFirstPartyServiceRequest(req)) return true;
    const surface = requestSurface(req);
    return surface === 'federation-signing' || surface === 'federation-lookup';
  },
});

// General rate limiting middleware (exclude file uploads). The previous
// ceiling of 150/15min was below what a single signed-in user generates
// against the API in normal usage (feed scrolling, profile loads, sockets'
// REST fallback, device-first token mints), which surfaced as
// misleading 429s on unrelated endpoints. The userRateLimiter below still caps
// per-account traffic. IdP worker server-to-server paths are skipped (see
// isIdpServiceToServicePath) so shared-egress traffic never exhausts this budget.
const rateLimiter = rateLimit({
  prefix: 'rl:general:',
  windowMs: 15 * 60 * 1000,
  max: isProd ? 1000 : 2000,
  message: 'Too many requests, please try again later.',
  // Per SUBJECT for an authenticated caller, per IP for everyone else — see
  // `userPrincipal`. A shared backend egress IP would otherwise pool every
  // signed-in reader of a relying app into ONE bucket.
  keyGenerator: subjectOrIpKey,
  skip: (req: Request) =>
    req.path.startsWith('/files/upload') ||
    isIdpServiceToServicePath(req.path) ||
    isSessionHeaderValidationPath(req.path) ||
    isFederationServiceToServicePath(req.path) ||
    isServiceTokenMintPath(req.path) ||
    isCapabilityUrlPath(req.path) ||
    isCdnResolverPath(req.path) ||
    isEmailInboundWebhookPath(req.path) ||
    isFirstPartyServiceRequest(req),
});

// Dedicated high-ceiling limiter for the federation sign-on-behalf surface
// (see isFederationServiceToServicePath: /federation/*). Because those paths are
// skipped by rl:general and by serviceCredentialLimiter, this is their SOLE
// budget. Mounted at the `/federation` router in server.ts so it also bounds
// unauthenticated floods (it runs before serviceAuthMiddleware).
//
// Keyed like serviceCredentialLimiter (`serviceBudgetKey`): a verified service
// credential is charged to `<appId>:federation-signing` or
// `<appId>:federation-lookup`, anything else to its hashed address. It was
// keyed by address alone, and every application in the cluster leaves through
// one NAT egress, so one application's backfill 429'd every other
// application's signing; and within one application, an outbox fan-out spent
// the budget the key lookups that verify its own signatures needed.
//
// The ceiling is deliberately high: a relying app's outbox backfill / delivery
// fan-out signs tens of thousands of requests in a burst. Sizing for the
// empirical worst case — a sustained ~25 req/s backfill (a 12k-post
// reconciliation) plus concurrent live delivery — needs well above the general
// 1000/15min: 60000/15min ≈ 66 req/s sustained is ~2.6x that peak, with room
// for live traffic, while still bounding a runaway loop or a compromised
// credential (whose signatures are already domain-scoped to its own actor).
// Unique prefix (`rl:federation:service:`) keeps this budget distinct from every
// other limiter (no ERR_ERL_DOUBLE_COUNT).
const federationServiceLimiter = rateLimit({
  prefix: 'rl:federation:service:',
  windowMs: 15 * 60 * 1000,
  max: isProd ? 60000 : 120000,
  message: 'Too many federation signing requests, please slow down.',
  keyGenerator: serviceBudgetKey,
  skip: (req: Request) => req.path.startsWith('/files/upload'),
});

// Dedicated high-ceiling limiter for the IdP worker's server-to-server READ
// calls (see isIdpServiceToServicePath: /session/validate/*). Because those
// paths are skipped by rl:general, this is their SOLE per-IP budget.
// The ceiling is deliberately high: each hit is the shared Cloudflare Worker
// egress fanning MANY users' device-first/IdP-chooser calls through one IP,
// not a single browser — yet it still bounds a runaway or compromised caller.
// Unique prefix (`rl:idp:service:`) keeps the IdP worker's server-to-server
// READ budget distinct from every other limiter (no ERR_ERL_DOUBLE_COUNT).
const idpServiceLimiter = rateLimit({
  prefix: 'rl:idp:service:',
  windowMs: 15 * 60 * 1000,
  max: isProd ? 20000 : 40000,
  message: 'Too many requests, please try again later.',
  keyGenerator: hashedIpKey,
  skip: (req: Request) => req.path.startsWith('/files/upload'),
});

// Dedicated limiter for the public by-id resolver (see isCdnResolverPath:
// /cdn/*). Because those paths are skipped by rl:general and slowDown, this is
// their SOLE budget. Mounted at the `/cdn` router in server.ts.
//
// Keyed per VISITOR: `cloud.oxy.so` forwards the visitor's address on its
// same-zone subrequest and `oxyTrustProxy` reads it exactly as it reads a
// browser's, so a forged header buys nothing. One visitor's page is dozens of
// resolves, but only on a miss in the Worker's edge cache, which keeps each
// redirect for the hour oxy-api states: 20000/15min (≈22 req/s sustained per
// address) leaves room for a carrier NAT or an office full of readers behind
// one address, while one scraper walking ids is still stopped at that rate.
// The same ceiling bounds a caller with no visitor to name — a Worker on
// another zone, which Cloudflare reports as one constant address — so that
// pool is bounded too, without any of it reaching the application budget.
// Unique prefix (`rl:cdn:`) keeps this budget distinct from every other
// limiter (no ERR_ERL_DOUBLE_COUNT).
const cdnResolverLimiter = rateLimit({
  prefix: 'rl:cdn:',
  windowMs: 15 * 60 * 1000,
  max: isProd ? 20000 : 40000,
  message: 'Too many file lookups, please try again later.',
  keyGenerator: hashedIpKey,
});

// The legacy budget of `/session/validate-header/` (see isSessionHeaderValidationPath),
// sized like idpServiceLimiter: one subject's validations are one per request
// an app serves them, and a request without a verified bearer falls back to the
// per-IP key, as `/session/validate/` is capped today.
const sessionHeaderValidationLimiter = rateLimit({
  prefix: 'rl:session:validate-header:',
  windowMs: 15 * 60 * 1000,
  max: isProd ? 20000 : 40000,
  message: 'Too many requests, please try again later.',
  keyGenerator: subjectOrIpKey,
});

/*
 * The live lane is intentionally off until its owner provisions and sizes all
 * three shared budgets. A fixed window can admit bursts at its boundaries;
 * this limits aggregate volume, not instantaneous concurrency or DoS.
 */
function liveBudget(name: string, hardMaximum: number): number | null {
  const raw = process.env[name];
  if (!raw || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 && value <= hardMaximum ? value : null;
}

const liveSessionEnabled = process.env.OXY_LIVE_SESSION_ENABLED === 'true';
const liveRedisConfigured = Boolean(process.env.REDIS_URL);
const liveSubjectMax = liveBudget('OXY_LIVE_SESSION_SUBJECT_PER_MINUTE', 60);
const liveAddressMax = liveBudget('OXY_LIVE_SESSION_IP_PER_MINUTE', 300);
const liveGlobalMax = liveBudget('OXY_LIVE_SESSION_GLOBAL_PER_MINUTE', 600);
const liveSubjectLimiter = rateLimit({
  prefix: 'rl:session:live:subject:',
  windowMs: 60_000,
  max: liveSubjectMax ?? 1,
  keyGenerator: subjectOrIpKey,
  failClosedOnStoreError: true,
});
const liveAddressLimiter = rateLimit({
  prefix: 'rl:session:live:ip:',
  windowMs: 60_000,
  max: liveAddressMax ?? 1,
  keyGenerator: hashedIpKey,
  failClosedOnStoreError: true,
});
const liveGlobalLimiter = rateLimit({
  prefix: 'rl:session:live:global:',
  windowMs: 60_000,
  max: liveGlobalMax ?? 1,
  keyGenerator: () => 'all',
  failClosedOnStoreError: true,
});

// Holder evidence shares no quota with live server-side authorization. It is
// disabled until its own capacity is explicitly provisioned on every task.
const holderEvidenceEnabled = process.env.OXY_HOLDER_EVIDENCE_ENABLED === 'true';
const holderEvidenceSubjectMax = liveBudget('OXY_HOLDER_EVIDENCE_SUBJECT_PER_MINUTE', 60);
const holderEvidenceAddressMax = liveBudget('OXY_HOLDER_EVIDENCE_IP_PER_MINUTE', 300);
const holderEvidenceGlobalMax = liveBudget('OXY_HOLDER_EVIDENCE_GLOBAL_PER_MINUTE', 600);
const holderEvidenceLimiters =
  holderEvidenceEnabled &&
  liveRedisConfigured &&
  holderEvidenceSubjectMax &&
  holderEvidenceAddressMax &&
  holderEvidenceGlobalMax
    ? {
        subject: rateLimit({
          prefix: 'rl:session:holder-evidence:subject:',
          windowMs: 60_000,
          max: holderEvidenceSubjectMax,
          keyGenerator: subjectOrIpKey,
          failClosedOnStoreError: true,
        }),
        address: rateLimit({
          prefix: 'rl:session:holder-evidence:ip:',
          windowMs: 60_000,
          max: holderEvidenceAddressMax,
          keyGenerator: hashedIpKey,
          failClosedOnStoreError: true,
        }),
        global: rateLimit({
          prefix: 'rl:session:holder-evidence:global:',
          windowMs: 60_000,
          max: holderEvidenceGlobalMax,
          keyGenerator: () => 'all',
          failClosedOnStoreError: true,
        }),
      }
    : null;

interface AuthorityBudget {
  enabled: boolean;
  errorFormat: 'legacy' | 'holder-evidence';
  subjectMax: number | null;
  addressMax: number | null;
  globalMax: number | null;
  subjectLimiter: ReturnType<typeof rateLimit>;
  addressLimiter: ReturnType<typeof rateLimit>;
  globalLimiter: ReturnType<typeof rateLimit>;
}

function runAuthorityBudget(
  req: Request,
  res: Response,
  next: NextFunction,
  budget: AuthorityBudget,
): void {
  const unavailable = () =>
    res
      .status(503)
      .json(
        budget.errorFormat === 'holder-evidence'
          ? { error: 'evidence_unavailable' }
          : { message: 'Session authority unavailable' },
      );
  const invalidBearer = () =>
    res
      .status(401)
      .json(
        budget.errorFormat === 'holder-evidence'
          ? { error: 'invalid_bearer' }
          : { message: 'Bearer cannot be verified' },
      );
  const redis = getRedisClient();
  if (
    !budget.enabled ||
    !liveRedisConfigured ||
    !budget.subjectMax ||
    !budget.addressMax ||
    !budget.globalMax ||
    redis?.status !== 'ready'
  ) {
    unavailable();
    return;
  }
  const failClosed: NextFunction = (error?: unknown) => {
    if (error || redis.status !== 'ready') {
      unavailable();
      return;
    }
    budget.addressLimiter(req, res, (addressError?: unknown) => {
      if (addressError || redis.status !== 'ready') {
        unavailable();
        return;
      }
      if (!process.env.ACCESS_TOKEN_SECRET) {
        unavailable();
        return;
      }
      const verified = verifiedSession(req);
      if (!verified.userId || verified.expiresAt === undefined) {
        // This is budget attribution, not proof that a session has ended.
        invalidBearer();
        return;
      }
      budget.globalLimiter(req, res, (globalError?: unknown) => {
        if (globalError || redis.status !== 'ready') {
          unavailable();
          return;
        }
        next();
      });
    });
  };
  budget.subjectLimiter(req, res, failClosed);
}

/** Separate live budget; legacy validations retain their existing limiter. */
function sessionHeaderValidationBudget(req: Request, res: Response, next: NextFunction): void {
  if (req.header('x-oxy-session-authority') !== 'live-v1') {
    sessionHeaderValidationLimiter(req, res, next);
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.vary('x-oxy-session-authority');
  runAuthorityBudget(req, res, next, {
    enabled: liveSessionEnabled,
    errorFormat: 'legacy',
    subjectMax: liveSubjectMax,
    addressMax: liveAddressMax,
    globalMax: liveGlobalMax,
    subjectLimiter: liveSubjectLimiter,
    addressLimiter: liveAddressLimiter,
    globalLimiter: liveGlobalLimiter,
  });
}

/** An independent, opt-in budget for holder-context evidence. */
function holderContextEvidenceBudget(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-store');
  if (!holderEvidenceLimiters) {
    res.status(503).json({ error: 'evidence_unavailable' });
    return;
  }
  runAuthorityBudget(req, res, next, {
    enabled: true,
    errorFormat: 'holder-evidence',
    subjectMax: holderEvidenceSubjectMax,
    addressMax: holderEvidenceAddressMax,
    globalMax: holderEvidenceGlobalMax,
    subjectLimiter: holderEvidenceLimiters.subject,
    addressLimiter: holderEvidenceLimiters.address,
    globalLimiter: holderEvidenceLimiters.global,
  });
}

// Per-IP rate limiting for /auth/*. This guards against blanket abuse of the
// auth surface; individual sensitive endpoints (/auth/challenge, /auth/verify,
// /auth/login, /auth/refresh, ...) layer their own tighter
// limiters on top. The ceiling here must stay well above realistic per-IP
// traffic for shared NAT egress (offices, mobile carriers): a single user
// signing in hits ~5–8 /auth/* endpoints, and active sessions refresh on
// /auth/refresh roughly every 15 minutes.
const authRateLimiter = rateLimit({
  prefix: 'rl:auth:',
  windowMs: 15 * 60 * 1000,
  max: isProd ? 300 : 2000,
  message: 'Too many authentication attempts from this IP, please try again later.',
  keyGenerator: hashedIpKey,
  // Mounted under `/auth`, so the mount point is in `baseUrl`, not `path`.
  // The email sign-in dialog polls `collect` every few seconds for the link's
  // 15 minutes; that route carries its own hashed-IP limiter
  // (`routes/signIn.ts`), so it is not charged here as well.
  //
  // A first-party SERVICE credential is charged to its app by
  // `serviceCredentialLimiter`, never to this per-IP pool: every service leaves
  // through the cluster's one NAT address, so here they shared 300/15min with
  // each other. Mention's MCP introspects each client request's token at
  // /auth/mcp/oauth/introspect; with a few connected clients that pool ran dry
  // and every MCP call failed with "Token validation is temporarily
  // unavailable" (2026-09-29).
  skip: (req: Request) =>
    req.path.startsWith('/files/upload') ||
    isServiceTokenMintPath(`${req.baseUrl}${req.path}`) ||
    `${req.baseUrl}${req.path}` === '/auth/signin/email/collect' ||
    isFirstPartyServiceRequest(req),
});

/**
 * Per-user rate limiting for authenticated requests.
 *
 * The ceiling was 200/15min — about 13 requests a minute — which describes a
 * human clicking a browser and nothing else. A RELYING APP's backend also reads
 * Oxy on the signed-in user's behalf (Mention's feed alone resolves the viewer's
 * blocked, restricted, following and follower lists per request), and those
 * reads are charged to the same account, so one reader scrolling spent the
 * budget in under a minute and the app 429'd itself. Mention's privacy reads
 * fail CLOSED, so what the reader actually saw was a 500 on every feed request.
 *
 * 2000/15min (≈2.2 req/s sustained) is above what a reader plus the app reading
 * for them generates, and still bounds one account: a compromised session or a
 * runaway client is throttled long before it is a load problem, and it is
 * throttled ALONE — this budget is per account, so it cannot become anyone
 * else's outage.
 */
const userRateLimiter = rateLimit({
  prefix: 'rl:user:',
  windowMs: 15 * 60 * 1000,
  max: isProd ? 2000 : 4000,
  message: 'Too many requests, please try again later.',
  keyGenerator: (req: Request) => {
    return (req as AuthRequest).user?.id || hashedIpKey(req);
  },
  skip: (req: Request) => {
    return req.path.startsWith('/files/upload') || !(req as AuthRequest).user;
  },
});

// Brute force protection middleware (exclude file uploads). Also skips the IdP
// worker's server-to-server paths (see isIdpServiceToServicePath): this is a
// sibling per-IP budget mounted alongside the general limiter, and its low
// delayAfter (100/15min) would otherwise add 500ms delays to the shared worker
// egress IP — a latency-based version of the same fail-closed amplification.
const bruteForceProtection = slowDown({
  windowMs: 15 * 60 * 1000,
  delayAfter: isProd ? 100 : 1000,
  delayMs: () => (isProd ? 500 : 100),
  // Same key as the general limiter: an authenticated request is charged to its
  // SUBJECT. Keyed purely by IP, a relying app's shared egress crossed
  // `delayAfter` almost immediately and every signed-in reader behind it paid a
  // 500ms penalty per request — a latency-shaped version of the same pooling.
  keyGenerator: subjectOrIpKey,
  skip: (req: Request) =>
    req.path.startsWith('/files/upload') ||
    isIdpServiceToServicePath(req.path) ||
    isSessionHeaderValidationPath(req.path) ||
    isFederationServiceToServicePath(req.path) ||
    isServiceTokenMintPath(req.path) ||
    isCapabilityUrlPath(req.path) ||
    isCdnResolverPath(req.path) ||
    isPublicClientMetadataPath(req.method, req.path) ||
    isEmailInboundWebhookPath(req.path) ||
    isFirstPartyServiceRequest(req),
});

/**
 * Security headers middleware using Helmet
 * Implements comprehensive HTTPS security headers following OWASP recommendations
 */
const securityHeaders = helmet({
  // Strict-Transport-Security: Enforce HTTPS for 1 year including subdomains
  hsts:
    process.env.NODE_ENV === 'production'
      ? {
          maxAge: 31536000,
          includeSubDomains: true,
          preload: true,
        }
      : false,

  // No Content-Security-Policy: oxy-api is JSON-only — a source-list CSP governs
  // no browsing context here. HTML origins use @oxy.so/core/server
  // buildOxyPagesHeaders / createOxySecurityHeaders instead.
  contentSecurityPolicy: false,

  // X-Frame-Options: Prevent clickjacking attacks
  frameguard: {
    action: 'deny',
  },

  // Referrer-Policy: Control referrer information
  referrerPolicy: {
    policy: 'strict-origin-when-cross-origin',
  },

  // API is consumed cross-origin by multiple frontend apps —
  // same-origin (Helmet default) blocks <img>, fetch, etc.
  crossOriginResourcePolicy: { policy: 'cross-origin' as const },

  // Not needed for API servers; can interfere with cross-origin consumers
  crossOriginOpenerPolicy: false,

  // X-Content-Type-Options: Prevent MIME type sniffing (enabled by default)
  // X-DNS-Prefetch-Control: Control browser DNS prefetching
  // X-Download-Options: Prevent IE from executing downloads in site context
  // X-Permitted-Cross-Domain-Policies: Restrict Adobe Flash and PDF
});

export {
  rateLimiter,
  serviceCredentialLimiter,
  idpServiceLimiter,
  sessionHeaderValidationLimiter,
  sessionHeaderValidationBudget,
  holderContextEvidenceBudget,
  federationServiceLimiter,
  cdnResolverLimiter,
  authRateLimiter,
  userRateLimiter,
  bruteForceProtection,
  securityHeaders,
};
