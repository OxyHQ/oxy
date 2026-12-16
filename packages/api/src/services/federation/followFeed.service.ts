/**
 * The follow feed of the federation connector (ADR 0069) — what Mention reads to
 * keep the follow each remote network holds in step with the graph here.
 *
 * Oxy owns the follow edge and writes a `follow_events` row in the transaction
 * that changes it, whichever surface made the change. The connector owns the
 * remote follow. This module only READS: it marks no event, claims none and does
 * not depend on the outbox worker (`followOutbox.worker.ts`), so what that worker
 * has or has not processed makes no difference here.
 *
 * Three reads:
 *
 *   - **changes** — which pairs changed, oldest first, from a cursor;
 *   - **states** — what is true of a pair NOW. A consumer converges on this and
 *     never applies a change's verb, so a repeated, late or reordered change is
 *     harmless;
 *   - **edges** — every local-to-remote follow, to count disagreements.
 *
 * ## The cursor
 *
 * `follow_events.id` is a uuid v7 for every row (the table is younger than uuid
 * ids), so primary-key order is generation order to the millisecond, across API
 * tasks to within their clock skew. An event becomes visible when its
 * transaction COMMITS, which can be after a later id: `safeCursor` therefore
 * never passes {@link FOLLOW_FEED_SETTLE_MS} ago, and the consumer re-reads that
 * tail until it is old enough. A transaction that commits later than that after
 * writing its event can be behind a cursor already persisted; the feed never
 * answers it, and only the edge walk and the states show the disagreement.
 *
 * Any cursor is honoured: an older one replays what the log still holds.
 */

import {
  FEDERATION_FOLLOW_CHANGES_HEAD,
  federationFollowChangeSchema,
  type FederationFollowChange,
  type FederationFollowChangesResponse,
  type FederationFollowEdgesResponse,
  type FederationFollowPair,
  type FederationFollowState,
  type FederationFollowTargetKind,
} from '@oxy.so/contracts';
import { and, asc, eq, gt, inArray, or } from '@oxy.so/db/drizzle';
import { getDb } from '../../config/postgres';
import { blocks } from '../../db/schema/blocks';
import { externalIdentities, externalIdentityActors } from '../../db/schema/externalIdentities';
import { followEvents } from '../../db/schema/followEvents';
import { followTargets } from '../../db/schema/followTargets';
import { userFollows } from '../../db/schema/userFollows';
import { users } from '../../db/schema/users';
import { getEquivalentUserGroups } from '../externalIdentityRegistry.service';
import { accountIdFromTargetUri } from '../followCommand.service';

/**
 * How far behind now the persistable cursor stays: longer than a follow
 * transaction takes to commit, plus the clock skew between API tasks.
 */
export const FOLLOW_FEED_SETTLE_MS = 60_000;
export const FOLLOW_FEED_DEFAULT_LIMIT = 200;
export const FOLLOW_EDGES_DEFAULT_LIMIT = 500;

/** The smallest uuid v7 of an instant: sorts before every id generated in or after it. */
export function followFeedFloorId(at: Date): string {
  const time = at.getTime().toString(16).padStart(12, '0');
  return `${time.slice(0, 8)}-${time.slice(8)}-7000-8000-000000000000`;
}

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

/**
 * One page of follow changes the connector may owe a remote network.
 *
 * The page is a bounded primary-key range of `follow_events`; filtering happens
 * on the page, so a page can answer fewer changes than it scanned (or none) and
 * the cursor still advances.
 */
export async function listFederationFollowChanges(input: {
  after: string;
  limit?: number;
  now?: Date;
}): Promise<FederationFollowChangesResponse> {
  const floor = followFeedFloorId(
    new Date((input.now ?? new Date()).getTime() - FOLLOW_FEED_SETTLE_MS),
  );
  if (input.after === FEDERATION_FOLLOW_CHANGES_HEAD) {
    return { changes: [], nextCursor: floor, safeCursor: floor, hasMore: false };
  }

  const limit = input.limit ?? FOLLOW_FEED_DEFAULT_LIMIT;
  const db = getDb();
  const page = await db
    .select({
      id: followEvents.id,
      type: followEvents.type,
      cause: followEvents.cause,
      followerId: followEvents.actorUserId,
      targetUri: followEvents.targetUri,
      createdAt: followEvents.createdAt,
    })
    .from(followEvents)
    .where(gt(followEvents.id, input.after))
    .orderBy(asc(followEvents.id))
    .limit(limit);

  const nextCursor = page.at(-1)?.id ?? input.after;
  // Cursors are text: the earlier of the two sorts first.
  const [safeCursor] = [nextCursor, floor].sort();
  return {
    changes: await federationChangesOf(page),
    nextCursor,
    safeCursor,
    hasMore: page.length === limit,
  };
}

interface ScannedEvent {
  id: string;
  type: string;
  cause: string;
  followerId: string;
  targetUri: string;
  createdAt: Date;
}

/**
 * The events of a page that concern a LOCAL account's follow of a REMOTE one.
 *
 * An inbound federation follow is excluded three ways (its cause, a remote
 * follower, a local target), so nothing a remote server told Oxy is sent back
 * to it. A target that no longer exists is kept: what was followed there may
 * still be followed remotely.
 */
async function federationChangesOf(
  page: readonly ScannedEvent[],
): Promise<FederationFollowChange[]> {
  const candidates = page.flatMap((event) => {
    const type = federationFollowChangeSchema.shape.type.safeParse(event.type);
    // `federation_inbound` is not a cause the contract can carry.
    const cause = federationFollowChangeSchema.shape.cause.safeParse(event.cause);
    return type.success && cause.success ? [{ ...event, type: type.data, cause: cause.data }] : [];
  });
  if (candidates.length === 0) return [];

  const db = getDb();
  // The target row says which account a URI names (an application may have
  // registered its own URI, and identity convergence repoints it). A deleted
  // account takes its target row with it; the account URI still names it.
  const targetRows = await db
    .select({ uri: followTargets.canonicalUri, userId: followTargets.localUserId })
    .from(followTargets)
    .where(inArray(followTargets.canonicalUri, unique(candidates.map((event) => event.targetUri))));
  const targetByUri = new Map(targetRows.map((row) => [row.uri, row.userId]));
  const resolved = candidates.flatMap((event) => {
    const named = targetByUri.get(event.targetUri);
    const targetId = named === undefined ? accountIdFromTargetUri(event.targetUri) : named;
    return targetId ? [{ ...event, targetId }] : [];
  });
  if (resolved.length === 0) return [];

  const accounts = await db
    .select({ id: users.id, type: users.type })
    .from(users)
    .where(
      inArray(users.id, unique(resolved.flatMap((event) => [event.followerId, event.targetId]))),
    );
  const typeOf = new Map(accounts.map((account) => [account.id, account.type]));

  return resolved.flatMap((event) => {
    if (typeOf.get(event.followerId) === 'federated') return [];
    const target = typeOf.get(event.targetId);
    if (target !== undefined && target !== 'federated') return [];
    return [
      {
        id: event.id,
        type: event.type,
        cause: event.cause,
        followerId: event.followerId,
        targetId: event.targetId,
        occurredAt: event.createdAt.toISOString(),
      },
    ];
  });
}

/** What a target is, from the types of the accounts its identity group holds. */
function targetKindOf(types: readonly string[]): FederationFollowTargetKind {
  if (types.length === 0) return 'deleted';
  const remote = types.filter((type) => type === 'federated').length;
  if (remote === 0) return 'local';
  return remote === types.length ? 'remote' : 'moved';
}

/**
 * What is true of each pair now, in request order. A fixed number of reads
 * however many pairs are asked.
 *
 * A pair is answered only as far as mirroring a local account's follow of a
 * remote one needs (ADR 0069). A remote follower and a target with no remote
 * account in its identity group are answered nothing. Otherwise only the REMOTE
 * accounts of the target's group count: `following` is a follow of one of them,
 * and the ids and actors are theirs (plus the requested id). So the account here
 * that a `moved` target moved to is never followed, blocked or described, and
 * nothing about two accounts here is answered. Block and account status are
 * answered for a `remote` target alone, the one case where a Follow may be sent.
 *
 * `following` and `blocked` are judged across equivalent identities, as the
 * account graph reads them (`userService.isFollowing`), except that a remote
 * account's own follows are never counted as the follower's.
 */
export async function readFederationFollowStates(
  pairs: readonly FederationFollowPair[],
): Promise<FederationFollowState[]> {
  const db = getDb();
  const requested = unique(pairs.flatMap((pair) => [pair.followerId, pair.targetId]));
  const groups = await getEquivalentUserGroups(requested, db);
  const groupOf = (id: string): string[] => unique([id, ...(groups[id] ?? [])]);
  const followerSide = unique(pairs.flatMap((pair) => groupOf(pair.followerId)));
  const targetSide = unique(pairs.flatMap((pair) => groupOf(pair.targetId)));

  const [accountRows, edges, blockRows, sources] = await Promise.all([
    db
      .select({
        id: users.id,
        type: users.type,
        accountStatus: users.accountStatus,
        actorUri: users.federationActorUri,
      })
      .from(users)
      .where(inArray(users.id, unique([...followerSide, ...targetSide]))),
    db
      .select({ followerId: userFollows.followerId, followedId: userFollows.followedId })
      .from(userFollows)
      .where(
        and(
          inArray(userFollows.followerId, followerSide),
          inArray(userFollows.followedId, targetSide),
        ),
      ),
    db
      .select({ userId: blocks.userId, blockedId: blocks.blockedId })
      .from(blocks)
      .where(
        or(
          and(inArray(blocks.userId, followerSide), inArray(blocks.blockedId, targetSide)),
          and(inArray(blocks.userId, targetSide), inArray(blocks.blockedId, followerSide)),
        ),
      ),
    db
      .select({
        userId: externalIdentities.userId,
        canonicalAcct: externalIdentities.canonicalAcct,
        actorUri: externalIdentityActors.actorUri,
        protocol: externalIdentityActors.protocol,
      })
      .from(externalIdentities)
      .innerJoin(
        externalIdentityActors,
        eq(externalIdentityActors.canonicalAcct, externalIdentities.canonicalAcct),
      )
      .where(inArray(externalIdentities.userId, targetSide))
      .orderBy(asc(externalIdentityActors.createdAt), asc(externalIdentityActors.actorUri)),
  ]);
  const accounts = new Map(accountRows.map((account) => [account.id, account]));

  return pairs.map(({ followerId, targetId }) => {
    const followerGroup = groupOf(followerId);
    const targetIds = groupOf(targetId).sort();
    const follower = accounts.get(followerId);
    const federatedFollower = follower?.type === 'federated';
    const kind = targetKindOf(targetIds.flatMap((id) => accounts.get(id)?.type ?? []));

    if (federatedFollower || (kind !== 'remote' && kind !== 'moved')) {
      return {
        followerId,
        targetId,
        following: false,
        blocked: false,
        follower: { status: null, federated: federatedFollower },
        target: { kind, status: null, userIds: [targetId], primaryActorUri: null, actors: [] },
      };
    }

    // A remote account's follows (a Move redirects one into an account here) are
    // its own network's, never the follower's.
    const followers = new Set(followerGroup.filter((id) => accounts.get(id)?.type !== 'federated'));
    const everyFollower = new Set(followerGroup);
    // The remote half of the group is all there is to mirror.
    const remoteIds = targetIds.filter((id) => accounts.get(id)?.type === 'federated');
    const remotes = new Set(remoteIds);
    const mayFollow = kind === 'remote';
    const own = sources.filter((source) => remotes.has(source.userId));

    // The account the profile is served as: the lowest id of the group that holds
    // an external identity (`resolveCanonicalUserId`), then the one asked about.
    const identified = own.map((source) => source.userId).sort()[0];
    const preference = unique([
      ...(identified ? [identified] : []),
      ...(remotes.has(targetId) ? [targetId] : []),
      ...remoteIds,
    ]);
    const primaryActorUri =
      preference
        .map(
          (id) =>
            accounts.get(id)?.actorUri ?? own.find((source) => source.userId === id)?.actorUri,
        )
        .find((uri) => !!uri) ?? null;

    const actors = new Map(
      own.map((source) => [
        source.actorUri,
        {
          actorUri: source.actorUri,
          canonicalAcct: source.canonicalAcct as string | null,
          protocol: source.protocol as string | null,
        },
      ]),
    );
    // An account created before the identity registry holds its actor only on itself.
    for (const id of remoteIds) {
      const actorUri = accounts.get(id)?.actorUri;
      if (actorUri && !actors.has(actorUri))
        actors.set(actorUri, { actorUri, canonicalAcct: null, protocol: null });
    }

    return {
      followerId,
      targetId,
      following: edges.some(
        (edge) => followers.has(edge.followerId) && remotes.has(edge.followedId),
      ),
      blocked:
        mayFollow &&
        blockRows.some(
          (block) =>
            (everyFollower.has(block.userId) && remotes.has(block.blockedId)) ||
            (remotes.has(block.userId) && everyFollower.has(block.blockedId)),
        ),
      follower: {
        status: mayFollow ? (follower?.accountStatus ?? 'missing') : null,
        federated: false,
      },
      target: {
        kind,
        status: mayFollow ? (accounts.get(targetId)?.accountStatus ?? 'missing') : null,
        userIds: unique([targetId, ...remoteIds]).sort(),
        primaryActorUri,
        actors: [...actors.values()],
      },
    };
  });
}

/**
 * One page of the walk over `user_follows` for the follows of a remote account by
 * a local one. A bounded primary-key range per call; every edge that exists for
 * the whole walk is answered once.
 */
export async function listFederationFollowEdges(input: {
  after?: string;
  limit?: number;
}): Promise<FederationFollowEdgesResponse> {
  const limit = input.limit ?? FOLLOW_EDGES_DEFAULT_LIMIT;
  const db = getDb();
  const page = await db
    .select({
      id: userFollows.id,
      followerId: userFollows.followerId,
      targetId: userFollows.followedId,
      createdAt: userFollows.createdAt,
    })
    .from(userFollows)
    .where(input.after ? gt(userFollows.id, input.after) : undefined)
    .orderBy(asc(userFollows.id))
    .limit(limit);
  const last = page.at(-1);
  if (!last) return { edges: [], nextCursor: null };

  const accounts = await db
    .select({ id: users.id, type: users.type })
    .from(users)
    .where(inArray(users.id, unique(page.flatMap((edge) => [edge.followerId, edge.targetId]))));
  const federated = new Set(
    accounts.filter((account) => account.type === 'federated').map((account) => account.id),
  );

  return {
    edges: page
      .filter((edge) => !federated.has(edge.followerId) && federated.has(edge.targetId))
      .map((edge) => ({
        followerId: edge.followerId,
        targetId: edge.targetId,
        createdAt: edge.createdAt.toISOString(),
      })),
    nextCursor: page.length === limit ? last.id : null,
  };
}
