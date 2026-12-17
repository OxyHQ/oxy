/**
 * The federation connector's follow feed (ADR 0069) against a REAL Postgres,
 * through the real service-token middleware.
 *
 * What is pinned:
 *  - only the attested workload of Mention's backend task is answered: another
 *    workload of Mention's application, another own service, a customer
 *    credential and a request with no service token are refused, without
 *    spending the connector's request budget;
 *  - the feed carries local follows of remote accounts and never an inbound
 *    federation follow, resumes from a cursor that cannot pass a late commit,
 *    and marks no event;
 *  - states answer what is true now, across equivalent identities, with the
 *    actors the target is reached through, and nothing about a pair that has no
 *    local follower or no remote account on the target side;
 *  - adding or removing a follow edge that the relationship write does not
 *    announce still emits its event.
 */

import { randomUUID } from 'node:crypto';
import {
  federationFollowChangesResponseSchema,
  federationFollowEdgesResponseSchema,
  federationFollowStatesResponseSchema,
  type FederationFollowChange,
  type FederationFollowState,
} from '@oxy.so/contracts';
import { and, eq, inArray } from '@oxy.so/db/drizzle';
import express from 'express';
import request from 'supertest';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import {
  applicationCredentials,
  applicationWorkloadIdentities,
  applications,
  users,
} from '../../db/schema';
import { blocks } from '../../db/schema/blocks';
import {
  canonicalUserRedirects,
  externalIdentities,
  externalIdentityActors,
} from '../../db/schema/externalIdentities';
import { followEvents } from '../../db/schema/followEvents';
import { followRelationships } from '../../db/schema/followRelationships';
import { followTargets } from '../../db/schema/followTargets';
import { userFollows } from '../../db/schema/userFollows';
import { errorHandler } from '../../middleware/errorHandler';
import {
  MENTION_APPLICATION_ID,
  MENTION_TASK_WORKLOAD_IDENTITY,
} from '../../scripts/seedOxyApplicationsSpecs';
import { applyVerifiedMoveRedirect } from '../../services/externalIdentityRegistry.service';
import {
  FOLLOW_FEED_SETTLE_MS,
  followFeedFloorId,
  listFederationFollowChanges,
} from '../../services/federation/followFeed.service';
import {
  accountTargetUri,
  moveAccountFollowers,
  unfollowEverywhere,
} from '../../services/followCommand.service';
import { mintServiceToken } from '../../services/serviceTokenMint.service';
import { userService } from '../../services/user.service';
import { bindWorkloadIdentity } from '../../services/workloadIdentityBinding.service';
import { generateMachineCredentialToken } from '../../utils/machineCredentialToken';
import federationRouter from '../federation';

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const app = express().use(express.json()).use('/federation', federationRouter).use(errorHandler);

const suffix = () => randomUUID().replace(/-/g, '').slice(0, 12);

/** Every account made here, so its follow events leave with this file. */
const accounts: string[] = [];

async function account(values: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ username: `u${suffix()}`, type: 'local', ...values })
    .returning({ id: users.id });
  accounts.push(row.id);
  return row.id;
}

/** A remote account as the identity registry holds it, with one actor per URI given. */
async function remoteAccount(actorCount = 1) {
  const name = `r${suffix()}`;
  const canonicalAcct = `${name}@remote.example`;
  const actorUris = Array.from(
    { length: actorCount },
    (_, index) => `https://bridge${index}.example/users/${name}`,
  );
  const id = await account({
    username: canonicalAcct,
    type: 'federated',
    federationActorUri: actorUris[0],
  });
  await getDb()
    .insert(externalIdentities)
    .values({ canonicalAcct, userId: id, network: 'remote.example' });
  for (const [index, actorUri] of actorUris.entries()) {
    await getDb()
      .insert(externalIdentityActors)
      .values({
        actorUri,
        canonicalAcct,
        transportAcct: canonicalAcct,
        protocol: 'activitypub',
        createdAt: new Date(Date.UTC(2026, 0, 1 + index)),
      });
  }
  return { id, canonicalAcct, actorUris };
}

/** The role of Mention's public MCP server: its application, not the connector. */
const MENTION_MCP_SUBJECT = 'arn:aws:iam::237343248947:role/oxy-mention-mcp-task';

/** Bindings made here; the subjects of real roles must not outlive this file. */
const bindings: string[] = [];

/** An own application with a bound workload, and the token it calls with. */
async function workload(
  applicationId?: string,
  subject = `arn:aws:iam::237343248947:role/test-${randomUUID()}`,
) {
  const owner = await account({ color: 'teal' });
  const id = applicationId ?? randomUUID();
  const own = { status: 'active', isOfficial: true, type: 'first_party' } as const;
  await getDb()
    .insert(applications)
    .values({ id, name: `Own ${suffix()}`, ownerAccountId: owner, scopes: [], ...own })
    .onConflictDoUpdate({ target: applications.id, set: own });
  const [row] = await getDb().select().from(applications).where(eq(applications.id, id));
  const { binding } = await bindWorkloadIdentity({
    applicationId: row.id,
    subject,
    environment: 'development',
    actor: { isPlatformStaff: true, describedAs: 'test' },
  });
  bindings.push(binding.id);
  const claims = {
    appId: row.id,
    appName: row.name,
    credentialId: binding.attestationId,
    ownerAccountId: row.ownerAccountId,
    environment: 'development' as const,
    tier: 'internal' as const,
    authority: 'first_party' as const,
  };
  return { application: row, binding, claims, token: mintServiceToken(claims) };
}

let mention: Awaited<ReturnType<typeof workload>>;

beforeAll(async () => {
  await connectPostgres();
  mention = await workload(MENTION_APPLICATION_ID, MENTION_TASK_WORKLOAD_IDENTITY.subject);
});

afterAll(async () => {
  // Pending events are a queue the outbox suite drains from the same database.
  await getDb().delete(followEvents).where(inArray(followEvents.actorUserId, accounts));
  await getDb()
    .delete(applicationWorkloadIdentities)
    .where(inArray(applicationWorkloadIdentities.id, bindings));
  await closePostgres();
});

const getChanges = (query: Record<string, string>, token = mention.token) =>
  request(app).get('/federation/follow-changes').query(query).auth(token, { type: 'bearer' });

/** Every change after `cursor` that names one of `followers`, following the pages. */
async function changesSince(
  cursor: string,
  followers: string[],
  limit = 200,
): Promise<FederationFollowChange[]> {
  const found: FederationFollowChange[] = [];
  let after = cursor;
  for (;;) {
    const response = await getChanges({ after, limit: String(limit) });
    expect(response.status).toBe(200);
    const page = federationFollowChangesResponseSchema.parse(response.body.data);
    found.push(...page.changes.filter((change) => followers.includes(change.followerId)));
    if (!page.hasMore) return found;
    after = page.nextCursor;
  }
}

/**
 * A cursor between what has happened and what happens next. Ids are ordered to
 * the millisecond only, so it takes one of its own.
 */
async function cursorNow(): Promise<string> {
  const next = Date.now() + 1;
  while (Date.now() < next) await new Promise((resolve) => setTimeout(resolve, 1));
  return followFeedFloorId(new Date(next));
}

async function states(pairs: Array<[string, string]>): Promise<FederationFollowState[]> {
  const response = await request(app)
    .post('/federation/follow-states')
    .auth(mention.token, { type: 'bearer' })
    .send({ pairs: pairs.map(([followerId, targetId]) => ({ followerId, targetId })) });
  expect(response.status).toBe(200);
  return federationFollowStatesResponseSchema.parse(response.body.data).states;
}

const eventsOf = (followerId: string, type: 'follow.created' | 'follow.removed') =>
  getDb()
    .select({
      targetUri: followEvents.targetUri,
      relationshipId: followEvents.relationshipId,
      cause: followEvents.cause,
    })
    .from(followEvents)
    .where(and(eq(followEvents.actorUserId, followerId), eq(followEvents.type, type)));

const removedEventsOf = (followerId: string) => eventsOf(followerId, 'follow.removed');
const createdEventsOf = (followerId: string) => eventsOf(followerId, 'follow.created');

/** The whole answer for a pair nothing is disclosed about. */
const withheld = (
  followerId: string,
  targetId: string,
  kind: FederationFollowState['target']['kind'],
  federated = false,
): FederationFollowState => ({
  followerId,
  targetId,
  following: false,
  blocked: false,
  follower: { status: null, federated },
  target: { kind, status: null, userIds: [targetId], primaryActorUri: null, actors: [] },
});

describe('who the follow feed answers', () => {
  const routes = [
    () => request(app).get('/federation/follow-changes').query({ after: 'head' }),
    () =>
      request(app)
        .post('/federation/follow-states')
        .send({ pairs: [{ followerId: 'a', targetId: 'b' }] }),
    () => request(app).get('/federation/follow-edges'),
  ];

  it("answers the workload of Mention's backend task on all three routes", async () => {
    expect(mention.claims.credentialId).toBe(MENTION_TASK_WORKLOAD_IDENTITY.credentialId);
    for (const route of routes) {
      expect((await route().auth(mention.token, { type: 'bearer' })).status).toBe(200);
    }
  });

  it("refuses every other workload of Mention's application, its MCP server included", async () => {
    for (const subject of [MENTION_MCP_SUBJECT, undefined]) {
      const sibling = await workload(MENTION_APPLICATION_ID, subject);
      for (const route of routes) {
        expect((await route().auth(sibling.token, { type: 'bearer' })).status).toBe(403);
      }
    }
  });

  it("does not spend the connector's request budget on a refused caller", async () => {
    const sibling = await workload(MENTION_APPLICATION_ID, MENTION_MCP_SUBJECT);
    const remaining = async () => {
      const response = await getChanges({ after: 'head' });
      expect(response.status).toBe(200);
      return Number(response.headers['ratelimit-remaining']);
    };
    const before = await remaining();
    for (const route of [...routes, ...routes]) {
      expect((await route().auth(sibling.token, { type: 'bearer' })).status).toBe(403);
    }

    expect(await remaining()).toBe(before - 1);
  });

  it('refuses another own service', async () => {
    const other = await workload();
    for (const route of routes) {
      expect((await route().auth(other.token, { type: 'bearer' })).status).toBe(403);
    }
  });

  it("refuses a customer credential of Mention's application", async () => {
    const [credential] = await getDb()
      .insert(applicationCredentials)
      .values({
        applicationId: MENTION_APPLICATION_ID,
        name: `key ${suffix()}`,
        publicKey: `oxy_dk_${suffix()}`,
        secretHash: generateMachineCredentialToken('development').tokenHash,
        type: 'service',
        environment: 'development',
        scopes: ['federation:write'],
        createdByUserId: mention.application.ownerAccountId,
      })
      .returning();
    await getDb()
      .update(applications)
      .set({ scopes: ['federation:write'] })
      .where(eq(applications.id, MENTION_APPLICATION_ID));
    const token = mintServiceToken({
      ...mention.claims,
      credentialId: credential.id,
      authority: 'external',
      scopes: ['federation:write'],
    });

    for (const route of routes) {
      expect((await route().auth(token, { type: 'bearer' })).status).toBe(403);
    }
  });

  it('refuses a request with no service token, and a revoked workload', async () => {
    for (const route of routes) {
      expect((await route()).status).toBe(401);
    }
    const revoked = await workload(MENTION_APPLICATION_ID);
    await getDb()
      .delete(applicationWorkloadIdentities)
      .where(eq(applicationWorkloadIdentities.id, revoked.binding.id));
    expect((await getChanges({ after: 'head' }, revoked.token)).status).toBe(401);
  });
});

describe('GET /federation/follow-changes', () => {
  it("carries a local account's follow and unfollow of a remote one", async () => {
    const follower = await account();
    const target = await remoteAccount();
    const cursor = await cursorNow();

    await userService.followUser(follower, target.id);
    await cursorNow();
    await userService.unfollowUser(follower, target.id);

    const changes = await changesSince(cursor, [follower]);
    expect(changes.map(({ type, cause, targetId }) => ({ type, cause, targetId }))).toEqual([
      { type: 'follow.created', cause: 'user_action', targetId: target.id },
      { type: 'follow.removed', cause: 'user_action', targetId: target.id },
    ]);
  });

  it('leaves out local follows and everything a remote server told Oxy', async () => {
    const local = await account();
    const otherLocal = await account();
    const remote = await remoteAccount();
    const otherRemote = await remoteAccount();
    const cursor = await cursorNow();

    await userService.followUser(local, otherLocal);
    await userService.followUser(remote.id, local, {
      cause: 'federation_inbound',
      source: 'federation_inbound',
    });
    await userService.unfollowUser(remote.id, local, { cause: 'federation_inbound' });
    // A remote follower under any other cause, and an inbound cause on a pair
    // that would otherwise qualify.
    await userService.followUser(otherRemote.id, remote.id);
    await userService.followUser(local, remote.id, { cause: 'federation_inbound' });

    expect(await changesSince(cursor, [local, remote.id, otherRemote.id])).toEqual([]);
  });

  it('keeps the removal of a follow whose target account is gone', async () => {
    const follower = await account();
    const target = await remoteAccount();
    await userService.followUser(follower, target.id);
    const cursor = await cursorNow();

    await userService.deleteFederatedActor(target.id);

    expect(await changesSince(cursor, [follower])).toEqual([
      expect.objectContaining({
        type: 'follow.removed',
        cause: 'reconciliation',
        targetId: target.id,
      }),
    ]);
  });

  it('advances past a page that holds no change', async () => {
    const follower = await account();
    const locals = [await account(), await account()];
    const target = await remoteAccount();
    const cursor = await cursorNow();
    for (const local of locals) await userService.followUser(follower, local);
    await userService.followUser(follower, target.id);

    const changes = await changesSince(cursor, [follower], 1);

    expect(changes.map((change) => change.targetId)).toEqual([target.id]);
  });

  it('never offers a cursor newer than the settle window, so a late commit is still read', async () => {
    const follower = await account();
    const target = await remoteAccount();
    const now = new Date();
    const cursor = followFeedFloorId(new Date(now.getTime() - 2 * FOLLOW_FEED_SETTLE_MS));
    await userService.followUser(follower, target.id);

    const first = await listFederationFollowChanges({ after: cursor, now });
    expect(first.changes.map((change) => change.followerId)).toContain(follower);
    expect(
      first.safeCursor <= followFeedFloorId(new Date(now.getTime() - FOLLOW_FEED_SETTLE_MS)),
    ).toBe(true);
    expect(first.safeCursor < first.nextCursor).toBe(true);

    // An id generated before the follow above, committed after it was read.
    const late = await account();
    const lateId = followFeedFloorId(new Date(now.getTime() - FOLLOW_FEED_SETTLE_MS + 1000));
    await getDb()
      .insert(followEvents)
      .values({
        id: lateId,
        eventId: `follow.created:${lateId}`,
        type: 'follow.created',
        cause: 'user_action',
        actorUserId: late,
        relationshipId: lateId,
        targetUri: accountTargetUri(target.id),
        targetKind: 'oxy.user',
      });

    const again = await listFederationFollowChanges({ after: first.safeCursor, now });
    expect(again.changes.map((change) => change.followerId)).toEqual(
      expect.arrayContaining([late, follower]),
    );
  });

  it('answers the end of the feed for head, with nothing to process', async () => {
    const before = Date.now();
    const response = await getChanges({ after: 'head' });
    const page = federationFollowChangesResponseSchema.parse(response.body.data);

    expect(page).toEqual({
      changes: [],
      nextCursor: page.safeCursor,
      safeCursor: page.safeCursor,
      hasMore: false,
    });
    expect(page.safeCursor >= followFeedFloorId(new Date(before - FOLLOW_FEED_SETTLE_MS))).toBe(
      true,
    );
    expect(page.safeCursor < followFeedFloorId(new Date())).toBe(true);
  });

  it('refuses to start from nowhere', async () => {
    expect((await getChanges({})).status).toBe(400);
    expect((await getChanges({ after: 'zzz' })).status).toBe(400);
    expect((await getChanges({ after: 'head', limit: '201' })).status).toBe(400);
  });

  it('serves processed and unprocessed events alike, and marks none', async () => {
    const follower = await account();
    const target = await remoteAccount();
    const cursor = await cursorNow();
    await userService.followUser(follower, target.id);
    await userService.unfollowUser(follower, target.id);
    await getDb()
      .update(followEvents)
      .set({ processedAt: new Date() })
      .where(and(eq(followEvents.actorUserId, follower), eq(followEvents.type, 'follow.created')));

    expect(await changesSince(cursor, [follower])).toHaveLength(2);

    const rows = await getDb()
      .select({
        type: followEvents.type,
        processedAt: followEvents.processedAt,
        claimedAt: followEvents.claimedAt,
        attempts: followEvents.attempts,
      })
      .from(followEvents)
      .where(eq(followEvents.actorUserId, follower));
    expect(rows.find((row) => row.type === 'follow.removed')).toMatchObject({
      processedAt: null,
      claimedAt: null,
      attempts: 0,
    });
  });
});

describe('POST /federation/follow-states', () => {
  it('answers each pair in request order with the actors of the target', async () => {
    const follower = await account();
    const followed = await remoteAccount(2);
    const notFollowed = await remoteAccount();
    await userService.followUser(follower, followed.id);

    const [first, second] = await states([
      [follower, followed.id],
      [follower, notFollowed.id],
    ]);

    expect(first).toEqual({
      followerId: follower,
      targetId: followed.id,
      following: true,
      blocked: false,
      follower: { status: 'active', federated: false },
      target: {
        kind: 'remote',
        status: 'active',
        userIds: [followed.id],
        primaryActorUri: followed.actorUris[0],
        actors: followed.actorUris.map((actorUri) => ({
          actorUri,
          canonicalAcct: followed.canonicalAcct,
          protocol: 'activitypub',
        })),
      },
    });
    expect(second).toMatchObject({ targetId: notFollowed.id, following: false });
  });

  it('reads the edge now, not what an event said', async () => {
    const follower = await account();
    const target = await remoteAccount();
    await userService.followUser(follower, target.id);
    await userService.unfollowUser(follower, target.id);

    expect((await states([[follower, target.id]]))[0].following).toBe(false);
  });

  it.each(['follower blocks target', 'target blocks follower'])(
    'reports a block: %s',
    async (direction) => {
      const follower = await account();
      const target = await remoteAccount();
      await userService.followUser(follower, target.id);
      await getDb()
        .insert(blocks)
        .values(
          direction === 'follower blocks target'
            ? { userId: follower, blockedId: target.id }
            : { userId: target.id, blockedId: follower },
        );

      expect((await states([[follower, target.id]]))[0]).toMatchObject({
        following: true,
        blocked: true,
      });
    },
  );

  it('judges the follow across equivalent identities', async () => {
    const follower = await account();
    const canonical = await remoteAccount();
    const alias = await account({
      type: 'federated',
      federationActorUri: `https://old.example/users/${suffix()}`,
    });
    await getDb()
      .insert(canonicalUserRedirects)
      .values({ userId: alias, canonicalUserId: canonical.id });
    await getDb().insert(userFollows).values({ followerId: follower, followedId: alias });

    const [state] = await states([[follower, canonical.id]]);

    expect(state.following).toBe(true);
    expect(state.target.userIds).toEqual([alias, canonical.id].sort());
    expect(state.target.kind).toBe('remote');
    expect(state.target.primaryActorUri).toBe(canonical.actorUris[0]);
    // The alias holds its actor only on the account row.
    expect(state.target.actors).toContainEqual({
      actorUri: expect.stringContaining('https://old.example/users/'),
      canonicalAcct: null,
      protocol: null,
    });
  });

  it('answers nothing about two accounts here, followed and blocked', async () => {
    const follower = await account();
    const target = await account({ accountStatus: 'archived' });
    await userService.followUser(follower, target);
    await getDb()
      .insert(blocks)
      .values([
        { userId: follower, blockedId: target },
        { userId: target, blockedId: follower },
      ]);
    // A second identity here does not make either side remote.
    const alias = await account();
    await getDb().insert(canonicalUserRedirects).values({ userId: alias, canonicalUserId: target });

    expect(
      await states([
        [follower, target],
        [target, follower],
      ]),
    ).toEqual([withheld(follower, target, 'local'), withheld(target, follower, 'local')]);
  });

  it('answers nothing for a remote follower, whatever the target', async () => {
    const remote = await remoteAccount();
    const otherRemote = await remoteAccount();
    const local = await account();
    await userService.followUser(remote.id, otherRemote.id);
    await userService.followUser(remote.id, local, { cause: 'federation_inbound' });
    await getDb().insert(blocks).values({ userId: local, blockedId: remote.id });
    const gone = randomUUID();

    expect(
      await states([
        [remote.id, otherRemote.id],
        [remote.id, local],
        [remote.id, gone],
      ]),
    ).toEqual([
      withheld(remote.id, otherRemote.id, 'remote', true),
      withheld(remote.id, local, 'local', true),
      withheld(remote.id, gone, 'deleted', true),
    ]);
  });

  it("never counts a remote account's own follows as the follower's", async () => {
    const old = await remoteAccount();
    const follower = await account();
    const target = await remoteAccount();
    await userService.followUser(old.id, target.id);
    await getDb()
      .insert(canonicalUserRedirects)
      .values({ userId: old.id, canonicalUserId: follower });

    const [state] = await states([[follower, target.id]]);

    expect(state).toMatchObject({ following: false, target: { kind: 'remote' } });
  });

  it('tells a deleted target apart, with nothing but its id', async () => {
    const follower = await account();
    const target = await remoteAccount();
    await userService.followUser(follower, target.id);
    await userService.deleteFederatedActor(target.id);
    const never = randomUUID();

    expect(
      await states([
        [follower, target.id],
        [follower, never],
      ]),
    ).toEqual([withheld(follower, target.id, 'deleted'), withheld(follower, never, 'deleted')]);
  });

  /** A verified Move of `from` into the account here `to`, as the Move service applies it. */
  const move = (from: string, to: string) =>
    getDb().transaction(async (tx) => {
      await applyVerifiedMoveRedirect(tx, { fromUserId: from, toUserId: to });
      await moveAccountFollowers(tx, { fromUserId: from, toUserId: to });
    });

  /** What a moved pair answers: the remote half alone. */
  const movedState = (
    followerId: string,
    targetId: string,
    old: Awaited<ReturnType<typeof remoteAccount>>,
    following: boolean,
  ): FederationFollowState => ({
    followerId,
    targetId,
    following,
    blocked: false,
    follower: { status: null, federated: false },
    target: {
      kind: 'moved',
      status: null,
      userIds: [...new Set([old.id, targetId])].sort(),
      primaryActorUri: old.actorUris[0],
      actors: old.actorUris.map((actorUri) => ({
        actorUri,
        canonicalAcct: old.canonicalAcct,
        protocol: 'activitypub',
      })),
    },
  });

  it('reports no follow between two accounts here for a moved target', async () => {
    const mover = await account();
    const native = await account();
    const old = await remoteAccount();
    // An account here with an actor of its own, none of which is the connector's.
    const next = await account({
      accountStatus: 'archived',
      federationActorUri: `https://here.example/users/${suffix()}`,
    });
    // One follow came over with the Move, the other was always between two accounts here.
    await userService.followUser(mover, old.id);
    await userService.followUser(native, next);
    await move(old.id, next);
    expect(await userService.isFollowing(mover, next)).toBe(true);
    expect(await userService.isFollowing(native, next)).toBe(true);

    expect(
      await states([
        [mover, old.id],
        [mover, next],
        [native, old.id],
        [native, next],
      ]),
    ).toEqual([
      movedState(mover, old.id, old, false),
      movedState(mover, next, old, false),
      movedState(native, old.id, old, false),
      movedState(native, next, old, false),
    ]);
  });

  it('counts a follow still held on the remote account of a moved target', async () => {
    const follower = await account();
    const old = await remoteAccount();
    const next = await account();
    await move(old.id, next);
    await getDb().insert(userFollows).values({ followerId: follower, followedId: old.id });

    expect(
      await states([
        [follower, old.id],
        [follower, next],
      ]),
    ).toEqual([movedState(follower, old.id, old, true), movedState(follower, next, old, true)]);
  });

  it('answers no block for a moved target, where no Follow may be sent', async () => {
    const follower = await account();
    const moved = await remoteAccount();
    const next = await account();
    await userService.followUser(follower, moved.id);
    await getDb().insert(blocks).values({ userId: next, blockedId: follower });
    await move(moved.id, next);

    expect((await states([[follower, moved.id]]))[0]).toMatchObject({
      following: false,
      blocked: false,
      target: { kind: 'moved' },
    });
  });

  it("says whether the follower and a remote target's account are archived or gone", async () => {
    const archivedFollower = await account({ accountStatus: 'archived' });
    const archived = await remoteAccount();
    await getDb().update(users).set({ accountStatus: 'archived' }).where(eq(users.id, archived.id));
    const gone = randomUUID();

    const [first, second] = await states([
      [archivedFollower, archived.id],
      [gone, archived.id],
    ]);

    expect(first).toMatchObject({
      follower: { status: 'archived', federated: false },
      target: { kind: 'remote', status: 'archived' },
    });
    expect(second).toMatchObject({
      following: false,
      follower: { status: 'missing', federated: false },
    });
  });

  it('takes 1 to 100 pairs', async () => {
    const post = (pairs: unknown[]) =>
      request(app)
        .post('/federation/follow-states')
        .auth(mention.token, { type: 'bearer' })
        .send({ pairs });
    const pair = { followerId: 'a', targetId: 'b' };

    expect((await post([])).status).toBe(400);
    expect((await post(Array.from({ length: 101 }, () => pair))).status).toBe(400);
    expect((await post(Array.from({ length: 100 }, () => pair))).status).toBe(200);
  });
});

describe('GET /federation/follow-edges', () => {
  it('walks every local follow of a remote account and no other edge', async () => {
    const follower = await account();
    const otherLocal = await account();
    const first = await remoteAccount();
    const second = await remoteAccount();
    for (const target of [first.id, second.id, otherLocal]) {
      await userService.followUser(follower, target);
    }
    await userService.followUser(first.id, otherLocal, { cause: 'federation_inbound' });
    await userService.followUser(second.id, first.id);

    const mine = [follower, otherLocal, first.id, second.id];
    const found: Array<{ followerId: string; targetId: string }> = [];
    let after: string | undefined;
    do {
      const response = await request(app)
        .get('/federation/follow-edges')
        .query({ limit: '2', ...(after ? { after } : {}) })
        .auth(mention.token, { type: 'bearer' });
      expect(response.status).toBe(200);
      const page = federationFollowEdgesResponseSchema.parse(response.body.data);
      found.push(...page.edges.filter((edge) => mine.includes(edge.followerId)));
      after = page.nextCursor ?? undefined;
    } while (after);

    expect(found.map((edge) => `${edge.followerId} ${edge.targetId}`).sort()).toEqual(
      [`${follower} ${first.id}`, `${follower} ${second.id}`].sort(),
    );
  });
});

describe('removing a follow edge that has no relationship', () => {
  /** An edge older than the relationship graph: the projection alone. */
  async function bareEdge(followerId: string, followedId: string): Promise<string> {
    const [edge] = await getDb()
      .insert(userFollows)
      .values({ followerId, followedId })
      .returning({ id: userFollows.id });
    return edge.id;
  }

  it('is announced by the account unfollow, and reaches the feed', async () => {
    const follower = await account();
    const target = await remoteAccount();
    const edgeId = await bareEdge(follower, target.id);
    const cursor = await cursorNow();

    await userService.unfollowUser(follower, target.id);

    expect(await removedEventsOf(follower)).toEqual([
      { targetUri: accountTargetUri(target.id), relationshipId: edgeId, cause: 'user_action' },
    ]);
    expect(await changesSince(cursor, [follower])).toEqual([
      expect.objectContaining({ type: 'follow.removed', targetId: target.id }),
    ]);
  });

  it('is not announced twice when the relationship already announces it', async () => {
    const follower = await account();
    const target = await remoteAccount();
    await userService.followUser(follower, target.id);

    await userService.unfollowUser(follower, target.id);

    expect(await createdEventsOf(follower)).toHaveLength(1);
    expect(await removedEventsOf(follower)).toHaveLength(1);
  });

  it('is announced for each bare edge of a bulk unfollow', async () => {
    const follower = await account();
    const bare = await remoteAccount();
    const full = await remoteAccount();
    await bareEdge(follower, bare.id);
    await userService.followUser(follower, full.id);

    await userService.bulkUnfollow(follower, [bare.id, full.id]);

    expect((await removedEventsOf(follower)).map((event) => event.targetUri).sort()).toEqual(
      [accountTargetUri(bare.id), accountTargetUri(full.id)].sort(),
    );
  });

  it('is announced by a v2 unfollow for an equivalent identity edge', async () => {
    const follower = await account();
    const target = await remoteAccount();
    const alias = await account({ type: 'federated' });
    await getDb()
      .insert(canonicalUserRedirects)
      .values({ userId: alias, canonicalUserId: target.id });
    await userService.followUser(follower, target.id);
    await bareEdge(follower, alias);
    const [relationship] = await getDb()
      .select({ id: followRelationships.id })
      .from(followRelationships)
      .where(eq(followRelationships.followerUserId, follower));

    await unfollowEverywhere({
      capability: {
        userId: follower,
        applicationId: null,
        grantId: null,
        scopes: [],
        sessionId: '',
      },
      relationshipId: relationship.id,
    });

    expect((await removedEventsOf(follower)).map((event) => event.targetUri).sort()).toEqual(
      [accountTargetUri(target.id), accountTargetUri(alias)].sort(),
    );
  });

  it('is announced when a verified Move takes the edge away', async () => {
    const follower = await account();
    const old = await remoteAccount();
    const next = await account();
    await bareEdge(follower, old.id);

    await getDb().transaction((tx) =>
      moveAccountFollowers(tx, { fromUserId: old.id, toUserId: next }),
    );

    expect(await removedEventsOf(follower)).toEqual([
      expect.objectContaining({ targetUri: accountTargetUri(old.id), cause: 'migration' }),
    ]);
    const remaining = await getDb()
      .select({ id: followTargets.id })
      .from(followTargets)
      .where(inArray(followTargets.localUserId, [next]));
    expect(remaining).toHaveLength(1);
  });
});

describe('adding a follow edge over a relationship already there', () => {
  /** A relationship whose `user_follows` edge is missing. */
  async function bareRelationship(followerId: string, targetUserId: string) {
    const [target] = await getDb()
      .insert(followTargets)
      .values({
        canonicalUri: accountTargetUri(targetUserId),
        kind: 'oxy.user',
        localUserId: targetUserId,
      })
      .returning({ id: followTargets.id });
    await getDb()
      .insert(followRelationships)
      .values({ followerUserId: followerId, followTargetId: target.id });
  }

  const edgeId = async (followerId: string, followedId: string) =>
    (
      await getDb()
        .select({ id: userFollows.id })
        .from(userFollows)
        .where(and(eq(userFollows.followerId, followerId), eq(userFollows.followedId, followedId)))
    )[0].id;

  it('is announced by the account follow, and reaches the feed', async () => {
    const follower = await account();
    const target = await remoteAccount();
    await bareRelationship(follower, target.id);
    const cursor = await cursorNow();

    await userService.followUser(follower, target.id);

    expect(await createdEventsOf(follower)).toEqual([
      {
        targetUri: accountTargetUri(target.id),
        relationshipId: await edgeId(follower, target.id),
        cause: 'user_action',
      },
    ]);
    expect(await changesSince(cursor, [follower])).toEqual([
      expect.objectContaining({ type: 'follow.created', targetId: target.id }),
    ]);
  });

  it('is announced once for each target of a bulk follow', async () => {
    const follower = await account();
    const half = await remoteAccount();
    const fresh = await remoteAccount();
    await bareRelationship(follower, half.id);

    await userService.bulkFollow(follower, [half.id, fresh.id]);

    expect((await createdEventsOf(follower)).map((event) => event.targetUri).sort()).toEqual(
      [accountTargetUri(half.id), accountTargetUri(fresh.id)].sort(),
    );
  });

  it('is announced when a verified Move adds the edge', async () => {
    const [halfway, complete] = [await account(), await account()];
    const old = await remoteAccount();
    const next = await account();
    await userService.followUser(halfway, old.id);
    await userService.followUser(complete, old.id);
    await bareRelationship(halfway, next);
    await userService.followUser(complete, next);

    await getDb().transaction((tx) =>
      moveAccountFollowers(tx, { fromUserId: old.id, toUserId: next }),
    );

    const toNext = async (followerId: string) =>
      (await createdEventsOf(followerId)).filter(
        (event) => event.targetUri === accountTargetUri(next),
      );
    expect(await toNext(halfway)).toEqual([
      {
        targetUri: accountTargetUri(next),
        relationshipId: await edgeId(halfway, next),
        cause: 'migration',
      },
    ]);
    // Following already: only the follow it made itself, nothing from the Move.
    expect((await toNext(complete)).map((event) => event.cause)).toEqual(['user_action']);
  });
});
