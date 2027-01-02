/**
 * `oxy.users` — people and their profiles.
 */
import type {
  ReauthProof,
  RecommendationItem,
  RecommendationRequest,
  UserProfileUpdate,
} from '@oxy.so/contracts';
import { recommendationRequestCheck, parseContract } from '@oxy.so/contracts/client';
import type { OxyContext } from '../client/context';
import type { PaginationInfo, SearchProfilesResponse, User } from '../models/interfaces';
import { buildQueryParams, type PaginationParams } from '../utils/apiUtils';
import { normalizeUserIdentity, normalizeUserIdentityOrNull } from '../utils/userIdentity';
import {
  OXY_IDENTITY_CACHE_PREFIXES,
  oxyUserByIdCacheKey,
  oxyUserByIdPath,
} from '../utils/identityCacheSweep';
import {
  OXY_ACCOUNT_LIST_CACHE_KEY,
  OXY_ACCOUNT_LIST_CACHE_QUERY_PREFIX,
  oxyAccountDetailCacheKey,
} from '../utils/accountCacheSweep';
import { extractErrorStatus, isCancelledError } from '../utils/errorUtils';
import { type BatchLookup, runBatchLookup } from '../utils/batchLookup';
import { logger } from '../logger';

const enc = encodeURIComponent;

/**
 * How long `DELETE /users/me` is waited for. Deleting an account removes its mail, files, sessions and
 * social graph before it answers (about 13 s in production), so the SDK's 5 s default cut it off and told
 * the person the network had failed, while the server went on and deleted the account (a signup QA run on
 * mention.org, 2026-12-31: the request is logged as aborted at 5.0 s and "Account deleted" 8 s later).
 * Every other request keeps the default.
 */
const ACCOUNT_DELETION_TIMEOUT_MS = 60_000;

/** How long the check that the account is gone is waited for: the SDK's usual wait, nothing slow about it. */
const ACCOUNT_GONE_CHECK_TIMEOUT_MS = 5_000;

const PROFILE_TTL = 5 * 60 * 1000;
const SESSION_USER_TTL = 2 * 60 * 1000;
const ME_TTL = 60 * 1000;
const SEARCH_TTL = 2 * 60 * 1000;

/**
 * Maximum number of ids sent per `POST /users/by-ids` request. Matches the
 * server-side batch cap; larger inputs are split into chunked calls.
 */
const USERS_BY_IDS_CHUNK_SIZE = 100;

/** A non-local user to find or create (`PUT /users/resolve`). */
/** The parts `users.lookupMany` can ask the server to compute. */
export type UsersByIdsInclude = 'counts' | 'links';

export interface LookupManyOptions {
  /**
   * Only these parts are computed and returned; a part not named is ABSENT from
   * each user (`_count`, `linksMetadata`), never an empty stand-in. Omit it for
   * the full profile.
   */
  include?: readonly UsersByIdsInclude[];
}

export interface ResolveExternalUserInput {
  type: 'federated' | 'agent' | 'automated';
  username: string;
  actorUri?: string;
  domain?: string;
  displayName?: string;
  avatar?: string;
  bio?: string;
  ownerId?: string;
}

/**
 * What proves an account deletion (`DELETE /users/me`):
 * - `reauth` — an account without a key: a code just sent to its email by
 *   `oxy.auth.requestReauthCode('delete_account')` (its password when it has
 *   no email), plus its authenticator code when it has one;
 * - `deviceKey` — a Commons account: signed with the identity key held on this
 *   device (plus `totpCode` when the account has an authenticator).
 */
export type DeleteAccountProof = { reauth: ReauthProof } | { deviceKey: true; totpCode?: string };

export class UsersApi {
  constructor(private readonly ctx: OxyContext) {}

  // ── Reads ────────────────────────────────────────────────────────────────

  /**
   * A user by id. Cached 5 minutes; pass `{ cache: false }` for a
   * registry-fresh read that neither serves nor overwrites a cached entry.
   */
  async get(userId: string, options?: { cache?: boolean }): Promise<User> {
    const user = await this.ctx.request<User>('GET', oxyUserByIdPath(userId), undefined, {
      cache: options?.cache ?? true,
      cacheTTL: PROFILE_TTL,
    });
    return normalizeUserIdentity(user);
  }

  /**
   * Many users by id, one round-trip per chunk of 100, with every id sorted
   * into what the server returned, what it answered WITHOUT, and what could
   * not be asked — see {@link BatchLookup}:
   *
   * - `found`: the users, normalized (`name.displayName` present), unordered
   *   (map by `id`);
   * - `missing`: ids a chunk was answered without — the server's word that the
   *   account does not exist or is not visible to this caller. Safe to cache
   *   as absent;
   * - `failed`: ids whose chunk failed (timeout, network, 5xx, 429). Unknown,
   *   not absent: ask again, never cache them as "nobody";
   * - `error`: the first chunk failure when `failed` is not empty.
   *
   * Never rejects for a chunk failure. Ids are deduplicated and blank ids
   * dropped (they appear in no list). `/users/by-ids` accepts a service token, a
   * user session or an anonymous caller and returns the same public payload in
   * every case: on a server that can mint a service token (`OxyServer`) the
   * chunks go over the service lane — an anonymous call from a backend is
   * charged to its shared NAT address's per-IP budget — and everywhere else
   * over the user bearer. Not cached.
   */
  async lookupMany(ids: string[], options: LookupManyOptions = {}): Promise<BatchLookup<User>> {
    const service = this.ctx.service?.available ? this.ctx.service : null;
    // `include` names the expensive parts the server computes (`counts`,
    // `links`). Omitted, the server answers the full profile, as before.
    const body = options.include ? { include: options.include } : {};
    return runBatchLookup<User>({
      method: 'users.lookupMany',
      keys: Array.from(
        new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
      ),
      chunkSize: USERS_BY_IDS_CHUNK_SIZE,
      fetchChunk: (chunk) =>
        service
          ? service.request<User[]>('POST', '/users/by-ids', { ids: chunk, ...body })
          : this.ctx.request<User[]>(
              'POST',
              '/users/by-ids',
              { ids: chunk, ...body },
              { cache: false },
            ),
      mapItem: (user) => normalizeUserIdentity(user),
      keyOf: (user) => (user?.id === undefined || user?.id === null ? undefined : String(user.id)),
      logContext: { mode: service ? 'service' : 'user' },
    });
  }

  /**
   * The users of {@link lookupMany}, and nothing else.
   *
   * **This conflates failure with absence**: a chunk that failed (a timeout, a
   * dropped connection) contributes nothing, exactly like ids the server does
   * not return, and this never rejects. Fine for a one-off render; WRONG for
   * anything that remembers who is missing — a cache of "unresolvable" ids
   * built on it treats one network blip as "these accounts do not exist".
   * Use {@link lookupMany} there, and cache only its `missing`.
   */
  async getMany(ids: string[]): Promise<User[]> {
    return (await this.lookupMany(ids)).found;
  }

  /** The signed-in user. Cached 1 minute. */
  async me(options?: { cache?: boolean }): Promise<User> {
    const user = await this.ctx.request<User>('GET', '/users/me', undefined, {
      cache: options?.cache ?? true,
      cacheTTL: ME_TTL,
    });
    return normalizeUserIdentity(user);
  }

  /** A profile by username. Cached 5 minutes; `{ cache: false }` as in `get`. */
  async byUsername(username: string, options?: { cache?: boolean }): Promise<User> {
    const user = await this.ctx.request<User>(
      'GET',
      `/profiles/username/${encodeURIComponent(username)}`,
      undefined,
      {
        cache: options?.cache ?? true,
        cacheTTL: PROFILE_TTL,
      },
    );
    return normalizeUserIdentity(user);
  }

  /** The user owning a public key. Public (pre-session): sends no bearer. */
  async byPublicKey(publicKey: string): Promise<User> {
    const user = await this.ctx.request<User>(
      'GET',
      `/auth/user/${encodeURIComponent(publicKey)}`,
      undefined,
      {
        cache: true,
        cacheTTL: SESSION_USER_TTL,
        skipAuth: true,
      },
    );
    return normalizeUserIdentity(user);
  }

  /** The user a session belongs to. */
  async bySession(sessionId: string): Promise<User> {
    const user = await this.ctx.request<User>('GET', `/session/user/${enc(sessionId)}`, undefined, {
      cache: true,
      cacheTTL: SESSION_USER_TTL,
    });
    return normalizeUserIdentity(user);
  }

  /** The users of many sessions in one request; `user` is `null` for a dead session. */
  async bySessions(sessionIds: string[]): Promise<Array<{ sessionId: string; user: User | null }>> {
    if (!Array.isArray(sessionIds) || sessionIds.length === 0) return [];
    const unique = Array.from(new Set(sessionIds)).sort();
    const entries = await this.ctx.request<Array<{ sessionId: string; user: User | null }>>(
      'POST',
      '/session/users/batch',
      { sessionIds: unique },
      // A read over POST: sorted ids make the body a stable cache/dedupe key.
      { cache: true, cacheTTL: SESSION_USER_TTL, deduplicate: true },
    );
    return entries.map((entry) => ({ ...entry, user: normalizeUserIdentityOrNull(entry.user) }));
  }

  /**
   * Search profiles. Pass `signal` from a search box: every keystroke would
   * otherwise run a search to completion while holding a request-queue slot.
   */
  async search(
    query: string,
    pagination?: PaginationParams,
    options?: { signal?: AbortSignal },
  ): Promise<SearchProfilesResponse> {
    const response = await this.ctx.request<SearchProfilesResponse>(
      'GET',
      '/profiles/search',
      buildQueryParams({ query, ...pagination }),
      { cache: true, cacheTTL: SEARCH_TTL, signal: options?.signal },
    );

    if (typeof response !== 'object' || response === null || !Array.isArray(response.data)) {
      throw new Error('Unexpected search response format');
    }

    const limit = pagination?.limit ?? response.data.length;
    const paginationInfo: PaginationInfo = response.pagination ?? {
      total: response.data.length,
      limit,
      offset: pagination?.offset ?? 0,
      hasMore: response.data.length === limit && limit > 0,
    };
    return { data: response.data, pagination: paginationInfo };
  }

  /**
   * Resolve a fediverse handle (`@user@mastodon.social`) to an Oxy profile by
   * WebFinger. `null` when it cannot be resolved — discovery is best-effort.
   * Cached 5 minutes: the profile carries the viewer-relative `relationship`.
   */
  async resolveHandle(handle: string): Promise<User | null> {
    try {
      const result = await this.ctx.request<User | null>(
        'GET',
        '/profiles/resolve',
        { handle },
        {
          cache: true,
          cacheTTL: PROFILE_TTL,
        },
      );
      return normalizeUserIdentityOrNull(result);
    } catch (error: unknown) {
      // A 404 (absent) and an upstream failure both return null; the log keeps
      // them distinguishable without turning expected misses into noise.
      const status = extractErrorStatus(error);
      logger.debug(
        status === 404
          ? 'users.resolveHandle: handle not found'
          : 'users.resolveHandle: discovery failed',
        {
          method: 'users.resolveHandle',
          handle,
          status,
          notFound: status === 404,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return null;
    }
  }

  /**
   * Find or create a non-local user (federated, agent, automated). All user
   * creation for external accounts goes through here — services never write
   * user data directly.
   */
  async resolveExternal(input: ResolveExternalUserInput): Promise<User> {
    return normalizeUserIdentity(await this.ctx.request<User>('PUT', '/users/resolve', input));
  }

  /** Profiles similar to `userId`, by co-follower overlap. Cached 5 minutes. */
  async similar(userId: string, limitOrPagination?: number | PaginationParams): Promise<User[]> {
    const pagination =
      typeof limitOrPagination === 'number'
        ? { limit: limitOrPagination }
        : (limitOrPagination ?? {});
    const users = await this.ctx.request<User[]>(
      'GET',
      `/profiles/${enc(userId)}/similar`,
      buildQueryParams(pagination),
      {
        cache: true,
        cacheTTL: PROFILE_TTL,
      },
    );
    return users.map((user) => normalizeUserIdentity(user));
  }

  /**
   * A COMMUNITY's moderators — the people who operate it (its active members),
   * public like the community. The API answers 404 for any other kind of
   * account. Cached 5 minutes.
   */
  async moderators(communityId: string): Promise<User[]> {
    const moderators = await this.ctx.request<User[]>(
      'GET',
      `/users/${enc(communityId)}/moderators`,
      undefined,
      { cache: true, cacheTTL: PROFILE_TTL },
    );
    return moderators.map((user) => normalizeUserIdentity(user));
  }

  /**
   * Profile recommendations. Works signed out (popular public profiles) and
   * personalises when signed in.
   *
   * Only `excludeTypes` / `limit` → the cached `GET /profiles/recommendations`.
   * Any scored field (`boosts`, `excludeIds`, `signalWeights`, `clientId`,
   * `offset`) → `POST` with the body validated by `recommendationRequestCheck`
   * (also cached, keyed on the body).
   */
  async recommendations(options?: RecommendationRequest): Promise<RecommendationItem[]> {
    const scored = Boolean(
      options &&
        (options.clientId !== undefined ||
          options.offset !== undefined ||
          (options.excludeIds?.length ?? 0) > 0 ||
          (options.boosts?.length ?? 0) > 0 ||
          options.signalWeights !== undefined),
    );

    try {
      if (scored && options) {
        const body = parseContract(recommendationRequestCheck, options);
        return await this.ctx.request<RecommendationItem[]>(
          'POST',
          '/profiles/recommendations',
          body,
          { cache: true },
        );
      }
      const params: Record<string, string> = {};
      if (options?.excludeTypes?.length) params.excludeTypes = options.excludeTypes.join(',');
      if (options?.limit !== undefined) params.limit = String(options.limit);
      return await this.ctx.request<RecommendationItem[]>(
        'GET',
        '/profiles/recommendations',
        Object.keys(params).length > 0 ? params : undefined,
        { cache: true },
      );
    } catch (error: unknown) {
      logger.debug('users.recommendations: discovery read failed', {
        method: 'users.recommendations',
        path: scored ? 'POST' : 'GET',
        excludeTypes: options?.excludeTypes,
        status: extractErrorStatus(error),
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  // ── The signed-in user ───────────────────────────────────────────────────

  /**
   * Update the signed-in user's profile and settings (`PUT /users/me`) —
   * including `notificationPreferences`, `userPreferences` and
   * `themePreference`.
   *
   * Every cached read that can return this user goes, in one pass: the
   * identity reads (the list `identityCacheSweep` owns) and the account forest
   * (a personal account IS this user, and `AccountNode.account` embeds it).
   *
   * A 401 with no token held rejects with `AUTH_REQUIRED_OFFLINE_SESSION: …` so
   * the caller knows to sync an offline session before retrying.
   */
  async updateMe(updates: UserProfileUpdate): Promise<User> {
    let result: User;
    try {
      result = normalizeUserIdentity(
        await this.ctx.request<User>('PUT', '/users/me', updates, { cache: false }),
      );
    } catch (error) {
      if (extractErrorStatus(error) === 401 && !this.ctx.oxy.session.isAuthenticated) {
        throw new Error('AUTH_REQUIRED_OFFLINE_SESSION: Session needs to be synced to get a token');
      }
      throw error;
    }

    const id = result?.id;
    this.ctx.http.invalidateCache({
      prefixes: [...OXY_IDENTITY_CACHE_PREFIXES, OXY_ACCOUNT_LIST_CACHE_QUERY_PREFIX],
      keys: id
        ? [oxyUserByIdCacheKey(id), OXY_ACCOUNT_LIST_CACHE_KEY, oxyAccountDetailCacheKey(id)]
        : [OXY_ACCOUNT_LIST_CACHE_KEY],
    });
    return result;
  }

  /**
   * Delete the signed-in account permanently. `confirmText` must equal the
   * username. See {@link DeleteAccountProof} for what confirms it.
   */
  async deleteMe(confirmText: string, proof: DeleteAccountProof): Promise<{ message: string }> {
    if ('reauth' in proof) {
      return this.sendDeletion({ confirmText, reauth: proof.reauth });
    }

    // Loaded on demand: only a Commons account deleting from its own device
    // needs the key store, and nobody else should ship it.
    const { KeyManager, SignatureService } = await import('../crypto/index');
    const publicKey = await KeyManager.getPublicKey();
    if (!publicKey) {
      throw new Error(
        'No identity found on this device. Account deletion requires the device that holds your identity key.',
      );
    }
    const timestamp = Date.now();
    const signature = await SignatureService.sign(`delete:${publicKey}:${timestamp}`);
    return this.sendDeletion({
      signature,
      timestamp,
      confirmText,
      ...(proof.totpCode ? { totpCode: proof.totpCode } : {}),
    });
  }

  /**
   * `DELETE /users/me`, waited for as long as a deletion takes. When no answer comes back at all (a timeout, a dropped
   * connection) the server may well have finished, so the account is asked for: gone means deleted, and the call
   * resolves. Any answer the server did give, a refusal included, is the answer and rejects as it always did.
   *
   * The server signs the account out of every device before it answers, so this client's session is usually gone, or
   * another account's, by then: `endsSession` keeps the answer.
   */
  private async sendDeletion(body: Record<string, unknown>): Promise<{ message: string }> {
    const sentWith = this.ctx.oxy.session.accessToken;
    const sentAs = this.ctx.oxy.session.userId;
    try {
      return await this.ctx.request<{ message: string }>('DELETE', '/users/me', body, {
        cache: false,
        endsSession: true,
        timeout: ACCOUNT_DELETION_TIMEOUT_MS,
      });
    } catch (error) {
      if (await this.accountIsGoneAfterLostAnswer(error, sentAs, sentWith)) {
        return { message: 'Account deleted successfully' };
      }
      throw error;
    }
  }

  /**
   * Whether a deletion that got no answer nevertheless succeeded: `GET /users/me` is refused (401, 403) or finds
   * nobody (404), since a deleted account's sessions are all ended. Only for a request that never got an HTTP answer
   * (status 0: a timeout or a network failure) and was not cancelled by the caller; an account that still answers is
   * not gone, and neither is one asked about from a device that is offline.
   *
   * It is asked as the account being deleted, even when this client has moved on to another account or to none since:
   * that other account answering says nothing about this one.
   */
  private async accountIsGoneAfterLostAnswer(
    error: unknown,
    sentAs: string | null,
    sentWith: string | null,
  ): Promise<boolean> {
    if (extractErrorStatus(error) !== 0 || isCancelledError(error)) return false;
    const movedOn = sentWith !== null && this.ctx.oxy.session.userId !== sentAs;
    try {
      await this.ctx.request('GET', '/users/me', undefined, {
        cache: false,
        retry: false,
        timeout: ACCOUNT_GONE_CHECK_TIMEOUT_MS,
        ...(movedOn ? { headers: { Authorization: `Bearer ${sentWith}` } } : {}),
      });
      return false;
    } catch (probe) {
      const status = extractErrorStatus(probe);
      return status === 401 || status === 403 || status === 404;
    }
  }
}
