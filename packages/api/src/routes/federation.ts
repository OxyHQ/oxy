import { hasServiceAuthority } from '../utils/serviceAuthority';
import { Router, type Response } from 'express';
import { and, eq, inArray, or, sql } from '@oxy.so/db/drizzle';
import { canonicalFederationHost } from '@oxy.so/federation';
import {
  resolveExternalIdentityRequestSchema,
  resolveExternalIdentityResponseSchema,
  lookupExternalIdentitiesRequestSchema,
  lookupExternalIdentitiesResponseSchema,
  instanceFetchSignRequestSchema,
  instanceFetchSignResponseSchema,
  federationFollowChangesQuerySchema,
  federationFollowChangesResponseSchema,
  federationFollowStatesRequestSchema,
  federationFollowStatesResponseSchema,
  federationFollowEdgesQuerySchema,
  federationFollowEdgesResponseSchema,
  type InstanceFetchSignRequest,
} from '@oxy.so/contracts';
import { requireFederationConnector } from '../middleware/federationConnectorWorkload';
import {
  listFederationFollowChanges,
  listFederationFollowEdges,
  readFederationFollowStates,
} from '../services/federation/followFeed.service';
import { serviceAuthMiddleware, type ServiceAuthRequest } from '../middleware/auth';
import type { ApplicationScope } from '../utils/applicationScopes';
import { asyncHandler, sendSuccess } from '../utils/asyncHandler';
import { validate } from '../middleware/validate';
import { rateLimit } from '../middleware/rateLimiter';
import { hashedIpKey } from '../utils/ipKey';
import {
  ApiError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  BadRequestError,
  ServiceUnavailableError,
} from '../utils/error';
import { logger } from '../utils/logger';
import { getDb } from '../config/postgres';
import { applications } from '../db/schema/applications';
import { users } from '../db/schema/users';
import { isPermanentlyGoneActor } from '../utils/profileQuery';
import userCache from '../utils/userCache';
import credentialDomainCache from '../utils/credentialDomainCache';
import {
  getUserPublicKey,
  signWithKeyId,
  federationService,
  type SourceFailure,
} from '../services/federation.service';
import {
  getEquivalentUserIds,
  getExternalIdentitiesForUser,
  resolveExternalIdentityUsers,
} from '../services/externalIdentityRegistry.service';
import { externalIdentities, externalIdentityActors } from '../db/schema/externalIdentities';
import { userService } from '../services/user.service';
import { applyFederationMove, FederationMoveRefused } from '../services/federationMove.service';
import {
  InstanceFetchRefused,
  InstanceKeyUnavailable,
  signInstanceFetch,
} from '../services/federation/instanceFetchSignature';
import {
  INSTAGRAM_GRAPH_PROTOCOL,
  instagramAcctFromHandle,
  instagramGraphUserIdFromActorUri,
  isInstagramGraphActorUri,
} from '../services/federation/instagramGraph';
import {
  DEFAULT_PURGE_LIMIT,
  purgeBlockedDomain,
  UnpurgeableDomainError,
} from '../services/federation/blockedDomainPurge.service';
import {
  actorGoneParamsSchema,
  actorGoneResponseSchema,
  publicKeyParamsSchema,
  publicKeyQuerySchema,
  signRequestSchema,
  federationFollowSchema,
  federationActorGoneSchema,
  federationActorDeleteSchema,
  federationDomainPurgeSchema,
  federationMoveSchema,
  type FederationMoveBody,
  type ActorGoneParams,
  type PublicKeyParams,
  type PublicKeyQuery,
  type SignRequestBody,
  type FederationFollowBody,
  type FederationActorGoneBody,
  type FederationActorDeleteBody,
  type FederationDomainPurgeBody,
  atprotoIdentityParamsSchema,
  atprotoIdentityRegisterSchema,
  atprotoIdentityByDidParamsSchema,
  type AtprotoIdentityParams,
  type AtprotoIdentityRegisterBody,
  type AtprotoIdentityByDidParams,
} from '../schemas/federation.schemas';
import {
  AtprotoIdentityRefused,
  atprotoIdentityByDid,
  ensureRotationKey,
  registerAtprotoIdentity,
} from '../services/federation/atprotoIdentity.service';
import { atprotoKeyBoxReady } from '../utils/atprotoKeyBox';

const router = Router();

const REQUIRED_SCOPE = 'federation:write';

/**
 * The identity routes also accept the narrow `federation:identities:resolve`
 * (see `utils/applicationScopes.ts`): a service that only needs "which Oxy user
 * is this remote account" (Oxy Move) must not hold signing authority.
 */
const IDENTITY_RESOLVE_SCOPE: ApplicationScope = 'federation:identities:resolve';

function assertIdentityResolveScope(req: ServiceAuthRequest): void {
  if (
    !hasServiceAuthority(req.serviceApp, REQUIRED_SCOPE) &&
    !hasServiceAuthority(req.serviceApp, IDENTITY_RESOLVE_SCOPE)
  ) {
    throw new ForbiddenError(
      `Missing required scope: ${REQUIRED_SCOPE} or ${IDENTITY_RESOLVE_SCOPE}`,
    );
  }
}

router.post(
  '/identities/resolve',
  serviceAuthMiddleware,
  validate({ body: resolveExternalIdentityRequestSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertIdentityResolveScope(req);
    const { actorUri, handle, transportAcct, protocol } = req.body ?? {};
    if (
      (typeof actorUri === 'string') === (typeof handle === 'string') ||
      (actorUri !== undefined &&
        (typeof actorUri !== 'string' || !actorUri || actorUri.length > 2048)) ||
      (handle !== undefined && (typeof handle !== 'string' || !handle || handle.length > 2048)) ||
      (transportAcct !== undefined &&
        (typeof transportAcct !== 'string' || transportAcct.length > 320))
    ) {
      throw new BadRequestError(
        'Exactly one actorUri or handle, and optional transportAcct, are required',
      );
    }
    // Business Discovery speaks only for Instagram accounts: by username (discovery)
    // or by a stored `instagram-graph:<igUserId>` actor (refresh). A Graph actor is
    // never resolved under another protocol, nor another actor under Graph's.
    const graphActor = typeof actorUri === 'string' && isInstagramGraphActorUri(actorUri);
    if (graphActor && !instagramGraphUserIdFromActorUri(actorUri)) {
      throw new BadRequestError('instagram-graph actorUri must be instagram-graph:<igUserId>');
    }
    if (graphActor && protocol !== undefined && protocol !== INSTAGRAM_GRAPH_PROTOCOL) {
      throw new BadRequestError('An instagram-graph actorUri requires protocol instagram-graph');
    }
    if (
      protocol === INSTAGRAM_GRAPH_PROTOCOL &&
      !graphActor &&
      (typeof handle !== 'string' || !instagramAcctFromHandle(handle))
    ) {
      throw new BadRequestError(
        'protocol instagram-graph requires an instagram.com handle or an instagram-graph:<igUserId> actorUri',
      );
    }
    const failure: SourceFailure = {};
    const result = await federationService.resolveExternalIdentity(
      { actorUri, handle, transportAcct, protocol },
      failure,
    );
    // The source's own HTTP refusal rides along, so a caller can tombstone a
    // gone (410) actor without fetching it to find out.
    if (!result)
      throw new NotFoundError(
        'External actor could not be verified',
        failure.sourceStatus !== undefined ? { sourceStatus: failure.sourceStatus } : undefined,
      );
    sendSuccess(res, resolveExternalIdentityResponseSchema.parse(result));
  }),
);

router.post(
  '/identities/lookup',
  serviceAuthMiddleware,
  validate({ body: lookupExternalIdentitiesRequestSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertIdentityResolveScope(req);
    const identifiers: unknown = req.body?.identifiers;
    if (
      !Array.isArray(identifiers) ||
      identifiers.length > 100 ||
      identifiers.length < 1 ||
      identifiers.some((value) => typeof value !== 'string' || !value || value.length > 2048)
    ) {
      throw new BadRequestError('identifiers must contain between 1 and 100 strings');
    }
    const requested = identifiers as string[];
    const normalized = requested.map((value) => value.trim().replace(/^@/, '').toLowerCase());
    const sources = await getDb()
      .select({
        userId: externalIdentities.userId,
        canonicalAcct: externalIdentities.canonicalAcct,
        actorUri: externalIdentityActors.actorUri,
        transportAcct: externalIdentityActors.transportAcct,
      })
      .from(externalIdentityActors)
      .innerJoin(
        externalIdentities,
        eq(externalIdentities.canonicalAcct, externalIdentityActors.canonicalAcct),
      )
      .where(
        or(
          inArray(externalIdentityActors.actorUri, requested),
          inArray(externalIdentityActors.transportAcct, normalized),
          inArray(externalIdentities.canonicalAcct, normalized),
        ),
      );
    const ids = requested.map(
      (identifier, index) =>
        sources.find(
          (source) =>
            source.actorUri === identifier ||
            source.transportAcct === normalized[index] ||
            source.canonicalAcct === normalized[index],
        )?.userId ?? identifier,
    );
    const projections = await resolveExternalIdentityUsers(ids);
    const identities = requested.map((identifier, index) => {
      const projection = projections.get(ids[index]);
      if (!projection?.externalIdentities.length)
        return { identifier, userId: null, externalIdentities: [], redirectedUserIds: [] };
      return { identifier, ...projection };
    });
    sendSuccess(res, lookupExternalIdentitiesResponseSchema.parse({ identities }));
  }),
);

/**
 * Uncached loader for the federation domains a given Application may sign for.
 *
 * SECURITY BOUNDARY (see {@link credentialDomainCache}): there is no explicit
 * federation-domain field on the Application, so — mirroring the
 * approved-clients derivation — we take the hostnames of the Application's
 * `redirectUris` as the set of domains its credentials may operate on. Only
 * `active` applications qualify; a suspended/deleted/pending app yields an empty
 * set and every host check then fails closed (403).
 *
 * FAIL CLOSED: a missing app, non-active status, or unparseable redirectUris all
 * resolve to an empty list. On a DB error we throw — the cache's loader wrapper
 * logs and treats the throw as an empty allow-list (deny), never a default.
 *
 * The status filter is a WHERE clause rather than a post-read comparison, so the
 * non-active case and the missing case reach the same `!app` branch and cannot
 * drift apart. There is no id-shape precheck: `appId` arrives from the verified
 * service token, `applications.id` is a `text` column, and an id that names no
 * application matches no row — which is the deny this function already returns.
 */
async function loadAllowedDomains(appId: string): Promise<string[]> {
  const [app] = await getDb()
    .select({ redirectUris: applications.redirectUris })
    .from(applications)
    .where(and(eq(applications.id, appId), eq(applications.status, 'active')))
    .limit(1);
  if (!app) {
    return [];
  }

  const hosts = new Set<string>();
  for (const uri of app.redirectUris) {
    try {
      hosts.add(canonicalFederationHost(new URL(uri).hostname));
    } catch {
      // A malformed redirect URI contributes no authorisation. `NOT NULL` on a
      // `text[]` constrains the array, not its elements, so a NULL element is
      // representable — `new URL(null)` throws here too and is denied the same
      // way, which is why the parse is the only filter.
    }
  }
  return Array.from(hosts);
}

/**
 * Resolve the set of federation hosts the requesting service credential may
 * operate on. Reads `req.serviceApp.appId` (set by serviceAuthMiddleware) and
 * resolves it through the short-TTL cache. Returns an empty set if the app id
 * is missing — the caller treats an empty set as "deny everything".
 */
async function getAllowedDomainsForRequest(req: ServiceAuthRequest): Promise<Set<string>> {
  const appId = req.serviceApp?.appId;
  if (typeof appId !== 'string' || appId.length === 0) {
    return new Set<string>();
  }
  return credentialDomainCache.getAllowedDomains(appId, () => loadAllowedDomains(appId));
}

/** Assert the requesting credential carries the federation:write scope. */
function assertFederationScope(req: ServiceAuthRequest): void {
  if (!hasServiceAuthority(req.serviceApp, REQUIRED_SCOPE)) {
    throw new ForbiddenError(`Missing required scope: ${REQUIRED_SCOPE}`);
  }
}

/** The two account columns every guard on this bridge decides on. */
type BridgeUser = Pick<typeof users.$inferSelect, 'type' | 'accountStatus'>;

/**
 * Load the `type` / `accountStatus` an anti-impersonation guard needs, or null
 * when no such account exists.
 *
 * Two named columns, not `select()`: `users` carries protected columns
 * (`db/schema/protectedColumns.ts` — the raw phone number, the
 * contact-discovery hashes, the refresh token) which a whole-row read would
 * hand to a route that has no use for any of them.
 */
async function loadBridgeUser(userId: string): Promise<BridgeUser | null> {
  const [user] = await getDb()
    .select({ type: users.type, accountStatus: users.accountStatus })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return user ?? null;
}

/**
 * GET /federation/public-key/:username?domain=<domain>
 *
 * Returns the PUBLIC half of the domain-scoped user key so a relying app (e.g.
 * Mention) can publish a spec-compliant `publicKey` block whose `id`/`owner`
 * live on its own domain. NEVER returns privateKeyPem.
 *
 * The requested `domain` MUST be one of the requesting credential's registered
 * federation hosts (derived from the Application's redirectUris), otherwise 403.
 * 404 when no account holds `username` and no key was ever minted for it.
 */
router.get(
  '/public-key/:username',
  serviceAuthMiddleware,
  validate({ params: publicKeyParamsSchema, query: publicKeyQuerySchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertFederationScope(req);

    const { username } = req.params as unknown as PublicKeyParams;
    const { domain } = req.query as unknown as PublicKeyQuery;

    const allowed = await getAllowedDomainsForRequest(req);
    if (!allowed.has(canonicalFederationHost(domain))) {
      logger.warn('federation/public-key: domain not authorised for credential', {
        appId: req.serviceApp?.appId,
        credentialId: req.serviceApp?.credentialId,
        domain,
      });
      throw new ForbiddenError('domain is not registered for this application');
    }

    // A user key is minted only for an account that holds the handle, so a
    // handle nobody holds (and that never had a key) has no key to publish.
    const publicKey = await getUserPublicKey(username, domain);
    if (!publicKey) {
      throw new NotFoundError('No account holds this handle');
    }
    return sendSuccess(res, {
      keyId: publicKey.keyId,
      publicKeyPem: publicKey.publicKeyPem,
    });
  }),
);

/**
 * GET /federation/actor-gone/:username
 *
 * Whether a LOCAL handle names an actor that is gone for good, which the relying
 * app's actor, inbox, collections and WebFinger then answer `410 Gone` instead
 * of 404. Asked by Mention only for a handle that resolved to no live account
 * (`@oxy.so/federation`'s `isActorGone`).
 *
 * `gone` is true while an archived channel, community or other non-personal
 * account holds the handle (`isPermanentlyGoneActor`). The account row is the
 * whole record: an archive is never undone and the handle cannot be registered
 * again, so the answer holds for as long as the row exists. A personal account
 * is never reported here; its deletion is answered from the app's own erasure
 * ledger, for that ledger's retention only.
 *
 * Read-only. An unknown handle is `gone: false`, never a 404, so a caller can
 * cache either answer the same way.
 *
 * @response 200 actorGoneResponseSchema Whether the handle's actor is gone for good.
 */
router.get(
  '/actor-gone/:username',
  serviceAuthMiddleware,
  validate({ params: actorGoneParamsSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertFederationScope(req);

    const { username } = req.params as unknown as ActorGoneParams;
    const [holder] = await getDb()
      .select({ kind: users.kind, type: users.type, accountStatus: users.accountStatus })
      .from(users)
      .where(sql`lower(btrim(${users.username})) = lower(btrim(${username}))`)
      .limit(1);
    return sendSuccess(
      res,
      actorGoneResponseSchema.parse({ username, gone: isPermanentlyGoneActor(holder) }),
    );
  }),
);

/**
 * POST /federation/sign
 *
 * Signs an HTTP-Signature signing string with the private key identified by
 * `keyId`. The private key NEVER leaves Oxy — only the base64 signature is
 * returned (sign-on-behalf).
 *
 * Validation order (each rejecting before the next):
 *  - federation:write scope            → 403
 *  - body schema (keyId is an https #main-key url; signingString begins with
 *    "(request-target):" and is <= MAX_SIGNING_STRING_LENGTH)  → 400 (validate)
 *  - keyId host == one of the credential's registered domains   → 403
 *  - key pair for keyId exists (no auto-create on the sign path) → 404
 */
router.post(
  '/sign',
  serviceAuthMiddleware,
  validate({ body: signRequestSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertFederationScope(req);

    const { keyId, signingString } = req.body as SignRequestBody;

    // keyId is already validated as an https URL ending in #main-key by the
    // schema; parsing here cannot throw, but guard defensively so the host check
    // is unambiguous.
    let keyIdHost: string;
    try {
      keyIdHost = canonicalFederationHost(new URL(keyId).hostname);
    } catch {
      throw new ForbiddenError('keyId host is not authorised for this application');
    }

    const allowed = await getAllowedDomainsForRequest(req);
    if (!allowed.has(keyIdHost)) {
      logger.warn('federation/sign: keyId host not authorised for credential', {
        appId: req.serviceApp?.appId,
        credentialId: req.serviceApp?.credentialId,
        keyIdHost,
      });
      throw new ForbiddenError('keyId host is not authorised for this application');
    }

    const signature = await signWithKeyId(keyId, signingString);
    if (signature === null) {
      throw new NotFoundError('No key pair exists for the requested keyId');
    }

    return sendSuccess(res, {
      keyId,
      algorithm: 'rsa-sha256',
      signature,
    });
  }),
);

/**
 * The ONLY scope `POST /federation/instance-fetch/sign` accepts. Not
 * `federation:write`: a holder of that signs through `/sign` with its own
 * domain's keys and has no reason to borrow Oxy's instance actor, and letting
 * it would make the smaller authority a side effect of the larger one.
 */
const INSTANCE_FETCH_SCOPE: ApplicationScope = 'federation:instance-fetch';

/**
 * One signature per remote GET. Oxy Move reads a Mastodon host at most once a
 * second per worker, so this is headroom for several concurrent migrations,
 * not a budget any single one approaches.
 */
const instanceFetchLimiter = rateLimit({
  prefix: 'rl:federation:instance-fetch:',
  windowMs: 60 * 1000,
  max: 1200,
  keyGenerator: (req) => (req as ServiceAuthRequest).serviceApp?.appId ?? hashedIpKey(req),
});

/**
 * POST /federation/instance-fetch/sign
 *
 * Oxy's instance actor signs ONE ActivityPub GET of `url` for the calling
 * service, which then sends the returned `Host`/`Date`/`Signature` on that GET
 * itself. The service holds no key and Oxy fetches nothing. See
 * `services/federation/instanceFetchSignature.ts` for why it is the instance
 * actor and what bounds it: GET only (Oxy composes the signing string), the
 * instance key only, public https URLs only.
 *
 *  - `federation:instance-fetch` scope     → 403
 *  - body schema (`{ url }`, strict)       → 400 (validate)
 *  - not https / credentials / not public  → 400 `details.reason`
 */
router.post(
  '/instance-fetch/sign',
  serviceAuthMiddleware,
  instanceFetchLimiter,
  validate({ body: instanceFetchSignRequestSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    if (!hasServiceAuthority(req.serviceApp, INSTANCE_FETCH_SCOPE)) {
      throw new ForbiddenError(`Missing required scope: ${INSTANCE_FETCH_SCOPE}`);
    }
    const { url } = req.body as InstanceFetchSignRequest;
    try {
      const signed = await signInstanceFetch(url);
      logger.debug('federation/instance-fetch: signed a GET', {
        appId: req.serviceApp?.appId,
        host: signed.headers.Host,
      });
      return sendSuccess(res, instanceFetchSignResponseSchema.parse(signed));
    } catch (error) {
      if (error instanceof InstanceFetchRefused) {
        logger.warn('federation/instance-fetch: refused to sign', {
          appId: req.serviceApp?.appId,
          reason: error.reason,
        });
        throw new BadRequestError(error.message, { reason: error.reason });
      }
      if (error instanceof InstanceKeyUnavailable) throw new ServiceUnavailableError(error.message);
      throw error;
    }
  }),
);

/**
 * POST /federation/follow
 *
 * Mirrors an inbound ActivityPub Follow/Undo-Follow into the Oxy follow graph on
 * behalf of a FEDERATED actor: when a remote actor follows (or unfollows) a
 * local user, Mention's backend calls this to create/remove the corresponding
 * Oxy edge. Idempotent — repeated calls never double-move the follower/following
 * counters.
 *
 * ANTI-IMPERSONATION: `followerUserId` MUST resolve to a `type:'federated'`
 * user. A service credential must never be able to move a LOCAL user's follow
 * graph — only the user themselves (via their own session) may do that. The
 * target must be a real, non-federated (local) user.
 */
router.post(
  '/follow',
  serviceAuthMiddleware,
  validate({ body: federationFollowSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertFederationScope(req);

    const { followerUserId, targetUserId, action } = req.body as FederationFollowBody;

    const [follower, target] = await Promise.all([
      loadBridgeUser(followerUserId),
      loadBridgeUser(targetUserId),
    ]);

    if (!follower) {
      throw new NotFoundError('follower user not found');
    }
    // Only a federated actor's graph may be moved by a service credential.
    if (follower.type !== 'federated') {
      throw new ForbiddenError('follower must be a federated user');
    }
    if (follower.accountStatus === 'archived') {
      throw new ConflictError('follower is archived');
    }
    if (!target) {
      throw new NotFoundError('target user not found');
    }
    if (target.accountStatus === 'archived') {
      throw new ConflictError('target is archived');
    }
    // A federated actor may only follow a local user through this bridge.
    if (target.type === 'federated') {
      throw new ForbiddenError('target must be a local (non-federated) user');
    }

    if (action === 'follow') {
      const { created, counts } = await userService.followUser(followerUserId, targetUserId, {
        cause: 'federation_inbound',
        source: 'federation_inbound',
      });
      return sendSuccess(res, { created, counts });
    }

    const { removed, counts } = await userService.unfollowUser(followerUserId, targetUserId, {
      cause: 'federation_inbound',
    });
    return sendSuccess(res, { removed, counts });
  }),
);

/**
 * POST /federation/actor-gone
 *
 * Marks a dead remote fediverse identity gone. Mention is the only component
 * that talks to the remote fediverse; when it receives an HTTP 410 Gone for an
 * actor (the remote Mastodon/Bluesky account was deleted) it calls this to
 * archive the corresponding Oxy user, so the dead identity leaves Oxy's
 * discovery/search surfaces instead of lingering as a 0-post ghost profile.
 *
 * SAFETY: the user document is NEVER hard-deleted — archival mirrors
 * `accountService.archiveAccount` (set `accountStatus: 'archived'`, invalidate
 * the user cache), so Oxy keeps the archived identity and Mention keeps its
 * FederatedActor tombstone; the follow-graph edges survive intact.
 *
 * ANTI-FOOTGUN: only a `type:'federated'` user may be archived here. Archiving a
 * local/agent/automated account would silently disable a real account, so a
 * non-federated target is rejected with 409 and never written.
 *
 * Idempotent: an already-archived actor returns 200 with `alreadyArchived:true`
 * and performs no write.
 */
router.post(
  '/actor-gone',
  serviceAuthMiddleware,
  validate({ body: federationActorGoneSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertFederationScope(req);

    const { oxyUserId } = req.body as FederationActorGoneBody;

    const user = await loadBridgeUser(oxyUserId);
    if (!user) {
      throw new NotFoundError('user not found');
    }
    // HARD GUARD: never archive a local/agent/automated account through this
    // service bridge — only a dead remote fediverse actor.
    if (user.type !== 'federated') {
      throw new ConflictError('user is not a federated actor and cannot be archived');
    }
    if ((await getExternalIdentitiesForUser(oxyUserId)).length > 1) {
      throw new ConflictError(
        'A multi-source identity cannot be archived by user id; retire the source actor separately',
      );
    }

    // Idempotent: an already-archived actor is a no-op 200.
    const alreadyArchived = user.accountStatus === 'archived';
    if (!alreadyArchived) {
      // Whitelist the single field; the `type = 'federated'` predicate re-asserts
      // the guard atomically so a concurrent type change can never let the write
      // touch a non-federated account.
      await getDb().transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('external-identity-registry'))`);
        const group = await getEquivalentUserIds(oxyUserId, tx);
        const sources = await tx
          .select({ actorUri: externalIdentityActors.actorUri })
          .from(externalIdentityActors)
          .innerJoin(
            externalIdentities,
            eq(externalIdentities.canonicalAcct, externalIdentityActors.canonicalAcct),
          )
          .where(inArray(externalIdentities.userId, group));
        if (group.length > 1 || sources.length > 1)
          throw new ConflictError('A multi-source identity cannot be archived by user id');
        await tx
          .update(users)
          .set({ accountStatus: 'archived' })
          .where(and(eq(users.id, oxyUserId), eq(users.type, 'federated')));
      });
      userCache.invalidate(oxyUserId);
      logger.info('federation/actor-gone: archived dead federated actor', {
        oxyUserId,
        appId: req.serviceApp?.appId,
        credentialId: req.serviceApp?.credentialId,
      });
    }

    return sendSuccess(res, {
      oxyUserId,
      accountStatus: 'archived',
      alreadyArchived,
    });
  }),
);

/**
 * POST /federation/actor-delete
 *
 * HARD-DELETES a dead remote fediverse identity and purges its Oxy follow-graph
 * edges. Mention calls this after an actor is permanently removed upstream (HTTP
 * 410 Gone for a deleted/spam account) to erase the ghost identity and its
 * social-graph residue from Oxy entirely — the irreversible counterpart to
 * `actor-gone` (which only archives, keeping the row).
 *
 * ANTI-FOOTGUN: only a `type:'federated'` user may be deleted here. The route
 * loads the user and rejects a non-federated target with 409 BEFORE any
 * destructive write; `userService.deleteFederatedActor` additionally re-asserts
 * `type = 'federated'` in the terminal `delete from users` predicate, so a real
 * account can never be hard-deleted through this bridge even under a race.
 *
 * Idempotent: an already-deleted (or never-known) id is a 200 no-op with
 * `deleted:false` — NOT a 404 — so a retried delete after a partial success
 * always converges.
 */
router.post(
  '/actor-delete',
  serviceAuthMiddleware,
  validate({ body: federationActorDeleteSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertFederationScope(req);

    const { oxyUserId } = req.body as FederationActorDeleteBody;

    const user = await loadBridgeUser(oxyUserId);
    // Idempotent: an unknown (or already-deleted) actor is a 200 no-op so a
    // retried delete converges instead of erroring.
    if (!user) {
      return sendSuccess(res, {
        oxyUserId,
        deleted: false,
        followEdgesRemoved: 0,
      });
    }
    // HARD GUARD: never hard-delete a local/agent/automated account through this
    // service bridge — only a dead remote fediverse actor.
    if (user.type !== 'federated') {
      throw new ConflictError('user is not a federated actor and cannot be deleted');
    }
    if ((await getExternalIdentitiesForUser(oxyUserId)).length > 1) {
      throw new ConflictError('A multi-source identity cannot be deleted by user id');
    }

    const { followEdgesRemoved } = await userService.deleteFederatedActor(oxyUserId);
    logger.info('federation/actor-delete: hard-deleted dead federated actor', {
      oxyUserId,
      followEdgesRemoved,
      appId: req.serviceApp?.appId,
      credentialId: req.serviceApp?.credentialId,
    });

    return sendSuccess(res, {
      oxyUserId,
      deleted: true,
      followEdgesRemoved,
    });
  }),
);

/**
 * Whether this deployment is ARMED for blocked-domain deletion.
 *
 * Deliberately separate from the request: `dryRun:false` says the caller
 * intends to delete, this says an operator has decided this environment may.
 * Both are required, so a confused, replayed or compromised caller cannot
 * destroy anything against a deployment nobody armed — and disarming is an env
 * change that needs no code deploy.
 *
 * Read per request rather than at module load so arming takes effect on the
 * next task start without a rebuild, and so tests can exercise both states.
 */
function isDomainPurgeArmed(): boolean {
  return process.env.FEDERATION_DOMAIN_PURGE_ENABLED === 'true';
}

/**
 * POST /federation/domain-purge
 *
 * Removes caller-owned mirrored media for a fediverse instance the calling app
 * has blocked. Shared actor rows, platform avatars, and graph edges are retained
 * because file ownership cannot prove that another app does not use an actor.
 *
 * Oxy holds NO blocklist and never will — the calling app owns that policy and
 * names one domain per call. The rationale, the ownership rules and the exact
 * host-matching semantics live in
 * `services/federation/blockedDomainPurge.service.ts`; this route is only the
 * authenticated door to them.
 *
 * WHOSE DATA: files are deleted only when their recorded `serviceAppId` is the
 * caller's own application id, taken from the SERVICE CREDENTIAL
 * (`req.serviceApp.appId`) and never from the request body — an app cannot ask
 * Oxy to delete another app's data. Every globally shared actor row is archived
 * and kept; tagged files can identify known app references, but their absence
 * is not proof that no untagged application reference exists.
 *
 * SAFE BY DEFAULT: `dryRun` defaults to true, so a caller that omits it gets a
 * plan. A real deletion needs `dryRun:false` AND
 * `FEDERATION_DOMAIN_PURGE_ENABLED=true` on the deployment; otherwise 409.
 *
 * BOUNDED AND RESUMABLE: at most `limit` actors (default 200) per call. The
 * response carries `done`, `nextCursor`, and `remaining` (informational only).
 * Loop until `done`, echoing `nextCursor` as `afterId` on each subsequent call.
 * Repeating a completed purge is a no-op, so a retry after a partial failure
 * converges.
 */
router.post(
  '/domain-purge',
  serviceAuthMiddleware,
  validate({ body: federationDomainPurgeSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertFederationScope(req);

    const { domain, dryRun, limit, afterId } = req.body as FederationDomainPurgeBody;

    const callerAppId = req.serviceApp?.appId;
    if (typeof callerAppId !== 'string' || callerAppId.length === 0) {
      // Without a caller identity there is no way to tell whose files these
      // are, so a purge would delete rows while sparing every file. Refuse.
      throw new ForbiddenError('service credential does not resolve to an application');
    }

    if (!dryRun && !isDomainPurgeArmed()) {
      throw new ConflictError(
        'blocked-domain purge is not armed on this deployment (FEDERATION_DOMAIN_PURGE_ENABLED)',
      );
    }

    let result: Awaited<ReturnType<typeof purgeBlockedDomain>>;
    try {
      result = await purgeBlockedDomain({
        domain,
        callerAppId,
        dryRun,
        limit: limit ?? DEFAULT_PURGE_LIMIT,
        afterId,
      });
    } catch (error) {
      // An unpurgeable domain (our own apex, or one that canonicalises to
      // nothing) is a caller mistake about WHICH domain, not a server fault.
      if (error instanceof UnpurgeableDomainError) {
        throw new ConflictError(error.message);
      }
      throw error;
    }

    logger.info('federation/domain-purge: pass complete', {
      requestedDomain: result.requestedDomain,
      canonicalDomain: result.canonicalDomain,
      dryRun: result.dryRun,
      appId: callerAppId,
      credentialId: req.serviceApp?.credentialId,
      actorsProcessed: result.actorsProcessed,
      actorsDeleted: result.actorsDeleted,
      actorsRetained: result.actorsRetained.length,
      filesDeleted: result.filesDeleted,
      localFollowersAffected: result.localFollowersAffected,
      remaining: result.remaining,
      done: result.done,
    });

    return sendSuccess(res, result);
  }),
);

/**
 * POST /federation/move — apply an inbound ActivityPub `Move` to a local account.
 *
 * Called by the app whose inbox received the Move (Mention), after the engine's
 * shape check (`parseInboundMove`). Requires `federation:write`. The target must
 * be a local actor on Oxy's own domain or one the calling application is
 * registered for. Oxy then verifies, itself, that the target has linked the old
 * account as an alias and that a FRESH fetch of the old actor names the target
 * as `movedTo` — see `services/federationMove.service.ts` for what is applied.
 *
 * Idempotent on `activityId`: a replay answers 200 with `replayed: true` and
 * the first application's counts. Refusals: 400 invalid target, 404 unknown
 * local account, 422 no alias / `movedTo` mismatch, 502 old actor unreachable.
 */
router.post(
  '/move',
  serviceAuthMiddleware,
  validate({ body: federationMoveSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertFederationScope(req);
    const body = req.body as FederationMoveBody;
    try {
      const outcome = await applyFederationMove({
        activityId: body.activityId,
        oldActorUri: body.oldActorUri,
        targetActorUri: body.targetActorUri,
        requestedByApplicationId: req.serviceApp?.appId ?? null,
        relayHosts: await getAllowedDomainsForRequest(req),
      });
      sendSuccess(res, outcome);
    } catch (error) {
      if (error instanceof FederationMoveRefused) {
        logger.info('federation/move refused', {
          reason: error.reason,
          oldActorUri: body.oldActorUri,
          appId: req.serviceApp?.appId,
        });
        throw new ApiError(error.status, error.message, error.reason);
      }
      throw error;
    }
  }),
);

/**
 * The federation connector polls the feed every few seconds and reads states in
 * batches; the budget leaves room to drain a backlog or walk the edges. It runs
 * after `requireFederationConnector`: the key is the application, so a refused
 * caller of the same application must not spend the connector's budget.
 */
const followFeedLimiter = rateLimit({
  prefix: 'rl:federation:follow-feed:',
  windowMs: 60 * 1000,
  max: 600,
  keyGenerator: (req) => (req as ServiceAuthRequest).serviceApp?.appId ?? hashedIpKey(req),
});

/**
 * GET /federation/follow-changes?after=<cursor|head>&limit=
 *
 * Which local accounts' follows of remote accounts changed, oldest first, from a
 * cursor (ADR 0069). Read-only: it marks no follow event. A change names a pair
 * to re-read with `/follow-states`; it is not an instruction.
 *
 *  - anyone but Mention's backend task → 403
 *  - `after` missing or not a cursor   → 400
 *
 * @response 200 federationFollowChangesResponseSchema
 */
router.get(
  '/follow-changes',
  serviceAuthMiddleware,
  requireFederationConnector,
  followFeedLimiter,
  validate({ query: federationFollowChangesQuerySchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const query = federationFollowChangesQuerySchema.parse(req.query);
    sendSuccess(
      res,
      federationFollowChangesResponseSchema.parse(await listFederationFollowChanges(query)),
    );
  }),
);

/**
 * POST /federation/follow-states
 *
 * What is true now of up to 100 follower/target pairs: what the target is
 * (`remote`, `moved`, `local` or `deleted`) and, for a local account's pair with
 * a remote or moved target, whether it follows one of the target's remote
 * accounts and the actors they are reached through; for a remote target also
 * whether a Follow is blocked and both accounts' status (ADR 0069). Nothing
 * about two accounts here is answered. Reads only.
 *
 *  - anyone but Mention's backend task → 403
 *  - body schema (`{ pairs }`)         → 400 (validate)
 *
 * @response 200 federationFollowStatesResponseSchema
 */
router.post(
  '/follow-states',
  serviceAuthMiddleware,
  requireFederationConnector,
  followFeedLimiter,
  validate({ body: federationFollowStatesRequestSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const { pairs } = federationFollowStatesRequestSchema.parse(req.body);
    sendSuccess(
      res,
      federationFollowStatesResponseSchema.parse({
        states: await readFederationFollowStates(pairs),
      }),
    );
  }),
);

/**
 * GET /federation/follow-edges?after=<cursor>&limit=
 *
 * A walk over every follow of a remote account by a local one, for the
 * connector to count where its remote follows disagree (ADR 0069).
 *
 *  - anyone but Mention's backend task → 403
 *
 * @response 200 federationFollowEdgesResponseSchema
 */
router.get(
  '/follow-edges',
  serviceAuthMiddleware,
  requireFederationConnector,
  followFeedLimiter,
  validate({ query: federationFollowEdgesQuerySchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const query = federationFollowEdgesQuerySchema.parse(req.query);
    sendSuccess(
      res,
      federationFollowEdgesResponseSchema.parse(await listFederationFollowEdges(query)),
    );
  }),
);

// ---------------------------------------------------------------------------
// Mention's Bluesky identities (Mention docs/bluesky-native.md#the-oxy-contract)
// ---------------------------------------------------------------------------

/** A refused registration, as the status a caller can act on. */
function atprotoRefusal(error: AtprotoIdentityRefused): ApiError {
  switch (error.reason) {
    case 'not_local_account':
    case 'no_rotation_key':
      return new NotFoundError(error.message, { reason: error.reason });
    case 'did_taken':
    case 'linked_atproto_account':
      return new ConflictError(error.message, { reason: error.reason });
    case 'plc_unavailable':
      return new ServiceUnavailableError(error.message, { reason: error.reason });
    default:
      return new BadRequestError(error.message, { reason: error.reason });
  }
}

/**
 * POST /federation/atproto/identities/:userId/rotation-key
 *
 * The account's rotation public key (`did:key`), created and sealed on first
 * use. Mention passes it as `recoveryKey` when it creates the account, which
 * puts it first among the DID's rotation keys. The federation connector only;
 * 503 while `ATPROTO_KEY_ENCRYPTION_KEY` is not configured.
 */
router.post(
  '/atproto/identities/:userId/rotation-key',
  serviceAuthMiddleware,
  requireFederationConnector,
  validate({ params: atprotoIdentityParamsSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    if (!atprotoKeyBoxReady()) {
      throw new ServiceUnavailableError('atproto identities are not configured');
    }
    const { userId } = req.params as AtprotoIdentityParams;
    try {
      sendSuccess(res, { rotationKey: await ensureRotationKey(userId) });
    } catch (error) {
      if (error instanceof AtprotoIdentityRefused) throw atprotoRefusal(error);
      throw error;
    }
  }),
);

/**
 * PUT /federation/atproto/identities/:userId  { did, handle }
 *
 * Records the DID and handle of the account Mention created, once its PLC
 * document names Oxy's key first, Mention's PDS and the handle. From then on
 * identity resolution treats the DID as this local account. Idempotent. The
 * federation connector only.
 */
router.put(
  '/atproto/identities/:userId',
  serviceAuthMiddleware,
  requireFederationConnector,
  validate({ params: atprotoIdentityParamsSchema, body: atprotoIdentityRegisterSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const { userId } = req.params as AtprotoIdentityParams;
    const { did, handle } = req.body as AtprotoIdentityRegisterBody;
    try {
      await registerAtprotoIdentity(userId, did, handle);
    } catch (error) {
      if (error instanceof AtprotoIdentityRefused) throw atprotoRefusal(error);
      throw error;
    }
    sendSuccess(res, { userId, did, handle });
  }),
);

/**
 * GET /federation/atproto/identities/by-did/:did
 *
 * The local account a Bluesky DID belongs to, for any service that resolves
 * identities: such a DID is never a remote identity. 404 for any other DID.
 */
router.get(
  '/atproto/identities/by-did/:did',
  serviceAuthMiddleware,
  validate({ params: atprotoIdentityByDidParamsSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    assertIdentityResolveScope(req);
    const { did } = req.params as AtprotoIdentityByDidParams;
    const identity = await atprotoIdentityByDid(did);
    if (!identity) throw new NotFoundError('Not a local Bluesky identity');
    sendSuccess(res, { did, ...identity });
  }),
);

export default router;
