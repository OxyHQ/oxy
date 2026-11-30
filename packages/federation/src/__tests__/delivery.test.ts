import { Readable } from 'node:stream';
import { createDomainPolicy } from '../apUri';
import {
  createDeliveryService,
  DeliveryAuthorizationDeniedError,
  type DeliveryServiceConfig,
  type DeliveryActorFields,
  type DeliveryQueueJob,
  type DeliverSingleHopResult,
} from '../node/delivery';
import { createUrlBuilders } from '../urls';
import { AP_CONTEXT } from '../apContext';
import type { HttpSignatureSigner } from '../httpSignature';

/**
 * Phase 4a delivery + follow-lifecycle proof.
 *
 * The follow-protocol activities (Follow / Accept / Undo(Follow)) and the
 * shared-inbox fan-out dedup are load-bearing bytes on the wire, so this suite
 * locks their exact shape + the `@context` each one carries (a bare AS2 string for
 * Follow; the full quote/poll `AP_CONTEXT` for Undo/Accept/Update) and the
 * dedup/fallback behaviour of `deliverToFollowers`.
 */

const DOMAIN = 'mention.earth';
const urls = createUrlBuilders(DOMAIN);

interface StoredActor extends DeliveryActorFields {
  uri: string;
}

/** A capturing test rig: records every delivered/queued activity + enqueue jobs. */
function makeRig(
  overrides: {
    actorsByUri?: Record<string, StoredActor>;
    followerActorUris?: string[];
    followerInboxes?: Record<string, { sharedInboxUrl?: string | null; inboxUrl?: string | null }>;
    enqueueReturns?: boolean;
    federationEnabled?: boolean;
    sharingEnabled?: boolean;
    assertSafeInboxUrl?: DeliveryServiceConfig<StoredActor>['assertSafeInboxUrl'];
    blockedHosts?: string[];
    authorizeDelivery?: DeliveryServiceConfig<StoredActor>['authorizeDelivery'];
  } = {},
) {
  const deliveredBodies: Array<{ url: string; body: string }> = [];
  const enqueued: DeliveryQueueJob[] = [];
  const fallbackCreates: Array<DeliveryQueueJob & { nextAttemptAt: Date }> = [];
  const fallbackInserts: Array<DeliveryQueueJob & { nextAttemptAt: Date }> = [];
  const upsertedFollows: Array<{
    localOxyUserId: string;
    remoteActorUri: string;
    activityId: string;
  }> = [];
  const deletedFollowIds: unknown[] = [];
  const refreshedInBackground: string[] = [];

  const signatures: string[] = [];
  const sign: HttpSignatureSigner = async (keyId) => {
    signatures.push(keyId);
    return 'TESTSIG';
  };
  const domainPolicy =
    overrides.blockedHosts === undefined
      ? createDomainPolicy({ domain: DOMAIN })
      : createDomainPolicy({ domain: DOMAIN, blockedDomains: overrides.blockedHosts });

  const config: DeliveryServiceConfig<StoredActor> = {
    federationEnabled: overrides.federationEnabled ?? true,
    authorizeDelivery: overrides.authorizeDelivery,
    userAgent: 'Mention/mention.earth (ActivityPub)',
    apContentType: 'application/activity+json',
    keys: {
      getPublicKey: async () => ({ keyId: `${urls.actor('alice')}#main-key`, publicKeyPem: 'PEM' }),
      sign,
    },
    urls,
    deliverSingleHop: async (url, init): Promise<DeliverSingleHopResult> => {
      deliveredBodies.push({ url, body: init.body });
      // 202 Accepted — success path (response body destroyed, never read).
      return {
        response: Readable.from([]) as unknown as DeliverSingleHopResult['response'],
        status: 202,
      };
    },
    assertSafeInboxUrl: overrides.assertSafeInboxUrl ?? (async () => ({ ok: true })),
    transport: {
      enqueueDelivery: async (job) => {
        enqueued.push(job);
        return overrides.enqueueReturns ?? true;
      },
      fallbackQueue: {
        create: async (job) => {
          fallbackCreates.push(job);
          return job;
        },
        insertMany: async (jobs) => {
          fallbackInserts.push(...jobs);
          return jobs;
        },
      },
    },
    store: {
      findActorByUri: async (uri) => overrides.actorsByUri?.[uri] ?? null,
      findActorInboxesByUris: async (uris) =>
        uris
          .map((u) => overrides.followerInboxes?.[u])
          .filter(
            (a): a is { sharedInboxUrl?: string | null; inboxUrl?: string | null } =>
              a !== undefined,
          ),
    },
    follows: {
      listAcceptedInboundFollowerActorUris: async () => overrides.followerActorUris ?? [],
      upsertOutboundPending: async (localOxyUserId, remoteActorUri, activityId) => {
        upsertedFollows.push({ localOxyUserId, remoteActorUri, activityId });
      },
      findOutbound: async (_localOxyUserId, remoteActorUri) => {
        const actor = overrides.actorsByUri?.[remoteActorUri];
        return actor
          ? { _id: actor._id, activityId: `${urls.actor('alice')}/follows/${String(actor._id)}` }
          : null;
      },
      deleteById: async (id) => {
        deletedFollowIds.push(id);
      },
    },
    actorRefresh: {
      refreshActorInBackground: (uri) => {
        refreshedInBackground.push(uri);
      },
      fetchRemoteActor: async (uri) => overrides.actorsByUri?.[uri] ?? null,
    },
    consent: { isSharingEnabled: async () => overrides.sharingEnabled ?? true },
    identity: {
      resolveUserByUsername: async () => ({
        name: { displayName: 'Alice' },
        bio: 'hi',
        avatar: 'https://cdn.example/a.png',
        createdAt: '2020-01-01T00:00:00.000Z',
      }),
    },
    profile: { getBanner: async () => 'https://cdn.example/banner.png' },
    buildLocalActorObject: (params) => ({
      id: urls.actor(params.username),
      type: 'Person',
      name: params.displayName,
    }),
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    isBlockedDomain: domainPolicy.isBlockedDomain,
  };

  return {
    service: createDeliveryService(config),
    config,
    signatures,
    deliveredBodies,
    enqueued,
    fallbackCreates,
    fallbackInserts,
    upsertedFollows,
    deletedFollowIds,
    refreshedInBackground,
  };
}

/** Flush pending microtasks so a fire-and-forget `void deliver(...)` runs. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const RealDate = Date;
beforeAll(() => {
  const FIXED_MS = RealDate.parse('2026-07-16T12:00:00.000Z');
  class FixedDate extends RealDate {
    constructor(...args: ConstructorParameters<typeof Date>) {
      if (args.length === 0) super(FIXED_MS);
      else super(...args);
    }
    static now(): number {
      return FIXED_MS;
    }
  }
  (globalThis as { Date: typeof Date }).Date = FixedDate as unknown as typeof Date;
});
afterAll(() => {
  (globalThis as { Date: typeof Date }).Date = RealDate;
});

describe('sendFollow', () => {
  it('delivers the exact Follow activity (bare AS2 @context) and records the outbound follow', async () => {
    const remote = 'https://remote.example/users/bob';
    const rig = makeRig({
      actorsByUri: {
        [remote]: { _id: 'ACTID', uri: remote, inboxUrl: 'https://remote.example/inbox' },
      },
    });

    const result = await rig.service.sendFollow('u-alice', 'alice', remote);
    await flush();

    expect(result).toEqual({ success: true, pending: false });
    expect(rig.refreshedInBackground).toEqual([remote]);
    expect(rig.upsertedFollows).toEqual([
      {
        localOxyUserId: 'u-alice',
        remoteActorUri: remote,
        activityId: `${urls.actor('alice')}/follows/ACTID`,
      },
    ]);
    // Byte-frozen Follow activity — the bare AS2 context (NOT the full AP_CONTEXT).
    expect(rig.deliveredBodies).toHaveLength(1);
    expect(rig.deliveredBodies[0].url).toBe('https://remote.example/inbox');
    expect(rig.deliveredBodies[0].body).toBe(
      `{"@context":"https://www.w3.org/ns/activitystreams","id":"${urls.actor('alice')}/follows/ACTID","type":"Follow","actor":"${urls.actor('alice')}","object":"${remote}"}`,
    );
  });

  it('durable: queues the Follow before resolving, resolving an uncached inbox first', async () => {
    const remote = 'https://remote.example/users/carol';
    const rig = makeRig();
    const fetched = { _id: 'CAROL', uri: remote, inboxUrl: 'https://remote.example/inbox' };
    const service = createDeliveryService({
      ...rig.config,
      actorRefresh: { ...rig.config.actorRefresh, fetchRemoteActor: async () => fetched },
    });

    expect(await service.sendFollow('u-alice', 'alice', remote, { durable: true })).toEqual({
      success: true,
      pending: false,
    });
    // Nothing left to the background: the job is queued when the call returns.
    expect(rig.enqueued).toEqual([
      expect.objectContaining({ targetInbox: 'https://remote.example/inbox' }),
    ]);
    expect(rig.upsertedFollows).toHaveLength(1);
    await expect(
      createDeliveryService({
        ...rig.config,
        actorRefresh: { ...rig.config.actorRefresh, fetchRemoteActor: async () => null },
      }).sendFollow('u-alice', 'alice', 'https://remote.example/users/nobody', { durable: true }),
    ).rejects.toThrow();
  });

  describe('durable: the follow row and the queue stay in step', () => {
    const remote = 'https://remote.example/users/bob';
    const actorsByUri = {
      [remote]: { _id: 'B', uri: remote, inboxUrl: 'https://remote.example/inbox' },
    };
    const send = (rig: ReturnType<typeof makeRig>) =>
      rig.service.sendFollow('u-alice', 'alice', remote, { durable: true });

    /** A follow store that holds one row, as an app's table would. */
    function withStore(rig: ReturnType<typeof makeRig>, initial?: { activityId: string }) {
      const store: { row: { _id: string; activityId: string } | null; log: string[] } = {
        row: initial ? { _id: 'ROW', ...initial } : null,
        log: [],
      };
      rig.config.follows.findOutbound = async () => store.row;
      rig.config.follows.upsertOutboundPending = async (_user, _uri, activityId) => {
        store.log.push('written');
        store.row = { _id: 'ROW', activityId };
      };
      rig.config.follows.deleteById = async () => {
        store.log.push('removed');
        store.row = null;
      };
      const enqueue = rig.config.transport.enqueueDelivery;
      rig.config.transport.enqueueDelivery = async (job) => {
        store.log.push('queued');
        return enqueue(job);
      };
      return store;
    }

    const failBothQueues = (rig: ReturnType<typeof makeRig>) => {
      rig.config.transport.fallbackQueue.create = async () => {
        throw new Error('database unavailable');
      };
    };
    const unsafeInbox = async () => ({ ok: false, reason: 'unresolvable' });

    it('writes a new follow before queueing it, so no Accept can arrive first', async () => {
      const rig = makeRig({ actorsByUri });
      const store = withStore(rig);

      await expect(send(rig)).resolves.toEqual({ success: true, pending: false });

      expect(store.log).toEqual(['written', 'queued']);
      expect(store.row?.activityId).toBe(`${urls.actor('alice')}/follows/B`);
    });

    it('queues over an existing row before rewriting it', async () => {
      const rig = makeRig({ actorsByUri });
      const store = withStore(rig, { activityId: 'earlier' });

      await send(rig);

      expect(store.log).toEqual(['queued', 'written']);
    });

    it.each([
      ['neither queue takes it', { enqueueReturns: false }, 'database unavailable'],
      ['the inbox fails the safety check', { assertSafeInboxUrl: unsafeInbox }, 'inbox refused'],
    ])('leaves no row for a new follow when %s', async (_, overrides, message) => {
      const rig = makeRig({ actorsByUri, ...overrides });
      const store = withStore(rig);
      failBothQueues(rig);

      await expect(send(rig)).rejects.toThrow(message);

      expect(store.row).toBeNull();
    });

    it.each([
      ['neither queue takes it', { enqueueReturns: false }, 'database unavailable'],
      ['the inbox fails the safety check', { assertSafeInboxUrl: unsafeInbox }, 'inbox refused'],
    ])('leaves an existing row untouched when %s', async (_, overrides, message) => {
      const rig = makeRig({ actorsByUri, ...overrides });
      const store = withStore(rig, { activityId: 'earlier' });
      failBothQueues(rig);

      await expect(send(rig)).rejects.toThrow(message);

      expect(store.row).toEqual({ _id: 'ROW', activityId: 'earlier' });
      expect(store.log).not.toContain('written');
      expect(store.log).not.toContain('removed');
    });

    it('reports why nothing was queued even when the new row cannot be removed', async () => {
      const rig = makeRig({ actorsByUri, enqueueReturns: false });
      withStore(rig);
      failBothQueues(rig);
      rig.config.follows.deleteById = async () => {
        throw new Error('delete failed');
      };

      await expect(send(rig)).rejects.toThrow('database unavailable');
    });
  });

  it('short-circuits when federation is disabled', async () => {
    const rig = makeRig({ federationEnabled: false });
    const result = await rig.service.sendFollow(
      'u-alice',
      'alice',
      'https://remote.example/users/bob',
    );
    expect(result).toEqual({ success: false, pending: false });
    expect(rig.deliveredBodies).toHaveLength(0);
    expect(rig.upsertedFollows).toHaveLength(0);
  });

  it('refuses to deliver Follow to a blocked origin even when the inbox is cached', async () => {
    const remote = 'https://blocked.example/users/bob';
    const rig = makeRig({
      blockedHosts: ['blocked.example'],
      actorsByUri: {
        [remote]: { _id: 'ACTID', uri: remote, inboxUrl: 'https://blocked.example/inbox' },
      },
    });

    const result = await rig.service.sendFollow('u-alice', 'alice', remote);
    await flush();

    expect(result).toEqual({ success: false, pending: false });
    expect(rig.upsertedFollows).toHaveLength(0);
    expect(rig.deliveredBodies).toHaveLength(0);
    expect(rig.enqueued).toHaveLength(0);
  });
});

describe('sendAccept', () => {
  it('delivers the exact Accept(Follow) activity with the full AP_CONTEXT', async () => {
    const remote = 'https://remote.example/users/bob';
    const rig = makeRig({
      actorsByUri: {
        [remote]: { _id: 'A', uri: remote, inboxUrl: 'https://remote.example/inbox' },
      },
    });

    await rig.service.sendAccept('u-alice', 'alice', 'https://remote.example/follows/1', remote);

    expect(rig.deliveredBodies).toHaveLength(1);
    const activity = JSON.parse(rig.deliveredBodies[0].body);
    expect(activity).toEqual({
      '@context': AP_CONTEXT,
      id: `${urls.actor('alice')}/accepts/${Date.now()}`,
      type: 'Accept',
      actor: urls.actor('alice'),
      object: {
        id: 'https://remote.example/follows/1',
        type: 'Follow',
        actor: remote,
        object: urls.actor('alice'),
      },
    });
  });

  it('is a no-op when the target actor has no inbox', async () => {
    const remote = 'https://remote.example/users/bob';
    const rig = makeRig({ actorsByUri: { [remote]: { _id: 'A', uri: remote } } });
    await rig.service.sendAccept('u-alice', 'alice', 'f1', remote);
    expect(rig.deliveredBodies).toHaveLength(0);
    expect(rig.enqueued).toHaveLength(0);
  });

  it('delivers Accept to sharedInboxUrl when inboxUrl is absent', async () => {
    const remote = 'https://remote.example/users/bob';
    const rig = makeRig({
      actorsByUri: {
        [remote]: {
          _id: 'A',
          uri: remote,
          sharedInboxUrl: 'https://remote.example/shared-inbox',
        },
      },
    });

    await rig.service.sendAccept('u-alice', 'alice', 'https://remote.example/follows/1', remote);

    expect(rig.deliveredBodies).toHaveLength(1);
    expect(rig.deliveredBodies[0].url).toBe('https://remote.example/shared-inbox');
  });

  it('skips Accept delivery to a blocked origin', async () => {
    const remote = 'https://blocked.example/users/bob';
    const rig = makeRig({
      blockedHosts: ['blocked.example'],
      actorsByUri: {
        [remote]: { _id: 'A', uri: remote, inboxUrl: 'https://blocked.example/inbox' },
      },
    });

    await rig.service.sendAccept('u-alice', 'alice', 'https://blocked.example/follows/1', remote);

    expect(rig.deliveredBodies).toHaveLength(0);
    expect(rig.enqueued).toHaveLength(0);
  });
});

describe('sendUndoFollow', () => {
  it('deletes the local follow, then delivers the exact Undo(Follow) with AP_CONTEXT', async () => {
    const remote = 'https://remote.example/users/bob';
    const rig = makeRig({
      actorsByUri: {
        [remote]: { _id: 'A', uri: remote, inboxUrl: 'https://remote.example/inbox' },
      },
    });

    const ok = await rig.service.sendUndoFollow('u-alice', 'alice', remote);
    await flush();

    expect(ok).toBe(true);
    expect(rig.deletedFollowIds).toEqual(['A']);
    expect(rig.deliveredBodies).toHaveLength(1);
    const activity = JSON.parse(rig.deliveredBodies[0].body);
    expect(activity).toEqual({
      '@context': AP_CONTEXT,
      id: `${urls.actor('alice')}/follows/A/undo`,
      type: 'Undo',
      actor: urls.actor('alice'),
      object: {
        id: `${urls.actor('alice')}/follows/A`,
        type: 'Follow',
        actor: urls.actor('alice'),
        object: remote,
      },
    });
  });

  it('removes the local follow but skips Undo delivery to a blocked origin', async () => {
    const remote = 'https://blocked.example/users/bob';
    const rig = makeRig({
      blockedHosts: ['blocked.example'],
      actorsByUri: {
        [remote]: { _id: 'A', uri: remote, inboxUrl: 'https://blocked.example/inbox' },
      },
    });

    const ok = await rig.service.sendUndoFollow('u-alice', 'alice', remote);
    await flush();

    expect(ok).toBe(true);
    expect(rig.deletedFollowIds).toEqual(['A']);
    expect(rig.deliveredBodies).toHaveLength(0);
    expect(rig.enqueued).toHaveLength(0);
  });
});

describe('sendUndoFollow, durable', () => {
  const remote = 'https://remote.example/users/bob';
  const inbox = 'https://remote.example/inbox';
  const actorsByUri = { [remote]: { _id: 'A', uri: remote, inboxUrl: inbox } };
  const durable = { durable: true } as const;

  /** The follow row exists whether or not the actor is cached. */
  function withFollowRow(rig: ReturnType<typeof makeRig>) {
    rig.config.follows.findOutbound = async () => ({
      _id: 'ROW',
      activityId: `${urls.actor('alice')}/follows/A`,
    });
  }

  it('queues the Undo before removing the follow, and posts nothing itself', async () => {
    const rig = makeRig({ actorsByUri });
    const order: string[] = [];
    const enqueue = rig.config.transport.enqueueDelivery;
    rig.config.transport.enqueueDelivery = async (job) => {
      order.push('queued');
      return enqueue(job);
    };
    rig.config.follows.deleteById = async () => {
      order.push('deleted');
    };

    const ok = await rig.service.sendUndoFollow('u-alice', 'alice', remote, durable);
    await flush();

    expect(ok).toBe(true);
    expect(order).toEqual(['queued', 'deleted']);
    expect(rig.deliveredBodies).toHaveLength(0);
    expect(rig.enqueued).toEqual([
      {
        targetInbox: inbox,
        senderOxyUserId: 'u-alice',
        activityJson: {
          '@context': AP_CONTEXT,
          id: expect.stringMatching(/\/follows\/A\/undo\/[0-9a-f-]{36}$/),
          type: 'Undo',
          actor: urls.actor('alice'),
          object: {
            id: `${urls.actor('alice')}/follows/A`,
            type: 'Follow',
            actor: urls.actor('alice'),
            object: remote,
          },
        },
      },
    ]);
  });

  it('gives every Undo its own id, so a queue keyed by activity id drops none', async () => {
    const rig = makeRig({ actorsByUri });

    await rig.service.sendUndoFollow('u-alice', 'alice', remote, durable);
    await rig.service.sendUndoFollow('u-alice', 'alice', remote, durable);

    const [first, second] = rig.enqueued.map((job) => job.activityJson);
    expect(second).toBeDefined();
    expect(first.id).not.toBe(second.id);
    expect(first.object).toEqual(second.object);
  });

  it('uses the durable fallback queue when the transport has none', async () => {
    const rig = makeRig({ actorsByUri, enqueueReturns: false });

    await expect(rig.service.sendUndoFollow('u-alice', 'alice', remote, durable)).resolves.toBe(
      true,
    );

    expect(rig.fallbackCreates).toHaveLength(1);
    expect(rig.deletedFollowIds).toEqual(['A']);
  });

  it('keeps the follow when neither queue takes the Undo', async () => {
    const rig = makeRig({ actorsByUri, enqueueReturns: false });
    rig.config.transport.fallbackQueue.create = async () => {
      throw new Error('database unavailable');
    };

    await expect(rig.service.sendUndoFollow('u-alice', 'alice', remote, durable)).rejects.toThrow(
      'database unavailable',
    );

    expect(rig.deletedFollowIds).toEqual([]);
  });

  it('resolves the inbox of an actor that is not cached before queueing', async () => {
    const rig = makeRig();
    withFollowRow(rig);
    rig.config.actorRefresh.fetchRemoteActor = async () => ({ uri: remote, inboxUrl: inbox });

    await expect(rig.service.sendUndoFollow('u-alice', 'alice', remote, durable)).resolves.toBe(
      true,
    );

    expect(rig.enqueued.map((job) => job.targetInbox)).toEqual([inbox]);
    expect(rig.deletedFollowIds).toEqual(['ROW']);
  });

  it('keeps the follow and throws when no inbox can be found', async () => {
    const rig = makeRig();
    withFollowRow(rig);

    await expect(rig.service.sendUndoFollow('u-alice', 'alice', remote, durable)).rejects.toThrow(
      `No inbox to deliver the Undo(Follow) to ${remote}`,
    );

    expect(rig.enqueued).toHaveLength(0);
    expect(rig.deletedFollowIds).toEqual([]);
  });

  it('keeps the follow and throws when the inbox fails the safety check', async () => {
    const rig = makeRig({
      actorsByUri,
      assertSafeInboxUrl: async () => ({ ok: false, reason: 'unresolvable' }),
    });

    await expect(rig.service.sendUndoFollow('u-alice', 'alice', remote, durable)).rejects.toThrow(
      'could not be queued',
    );

    expect(rig.enqueued).toHaveLength(0);
    expect(rig.fallbackCreates).toHaveLength(0);
    expect(rig.deletedFollowIds).toEqual([]);
  });

  it('refuses before any actor discovery, queueing or removal when not authorized', async () => {
    const rig = makeRig({ authorizeDelivery: async () => false });
    withFollowRow(rig);
    const fetched: string[] = [];
    rig.config.actorRefresh.fetchRemoteActor = async (uri) => {
      fetched.push(uri);
      return { uri, inboxUrl: inbox };
    };

    await expect(
      rig.service.sendUndoFollow('u-alice', 'alice', remote, durable),
    ).rejects.toBeInstanceOf(DeliveryAuthorizationDeniedError);

    expect(fetched).toEqual([]);
    expect(rig.enqueued).toHaveLength(0);
    expect(rig.deletedFollowIds).toEqual([]);
  });

  it.each([
    ['origin', 'https://blocked.example/users/bob', inbox],
    ['inbox', remote, 'https://blocked.example/inbox'],
  ])('removes the follow and queues nothing for a blocked %s', async (_, actorUri, inboxUrl) => {
    const rig = makeRig({
      blockedHosts: ['blocked.example'],
      actorsByUri: { [actorUri]: { _id: 'A', uri: actorUri, inboxUrl } },
    });

    await expect(rig.service.sendUndoFollow('u-alice', 'alice', actorUri, durable)).resolves.toBe(
      true,
    );

    expect(rig.deletedFollowIds).toEqual(['A']);
    expect(rig.enqueued).toHaveLength(0);
    expect(rig.fallbackCreates).toHaveLength(0);
  });

  it('does nothing without a follow row, or with federation off', async () => {
    const noRow = makeRig();
    await expect(noRow.service.sendUndoFollow('u-alice', 'alice', remote, durable)).resolves.toBe(
      false,
    );

    const off = makeRig({ actorsByUri, federationEnabled: false });
    await expect(off.service.sendUndoFollow('u-alice', 'alice', remote, durable)).resolves.toBe(
      false,
    );
    expect(off.deletedFollowIds).toEqual([]);
  });
});

describe('deliverToFollowers', () => {
  it('dedupes by shared inbox across followers + extraInboxes', async () => {
    const shared = 'https://shared.example/inbox';
    const rig = makeRig({
      followerActorUris: ['a', 'b', 'c'],
      followerInboxes: {
        a: { sharedInboxUrl: shared },
        b: { sharedInboxUrl: shared }, // same shared inbox → deduped
        c: { inboxUrl: 'https://c.example/inbox' },
      },
    });

    await rig.service.deliverToFollowers({ id: 'act1', type: 'Create' }, 'u-alice', 'alice', {
      // The first coincides with a follower's shared inbox (deduped); the second is new.
      extraInboxes: [shared, 'https://parent.example/inbox'],
    });

    expect(rig.enqueued.map((j) => j.targetInbox)).toEqual([
      shared,
      'https://c.example/inbox',
      'https://parent.example/inbox',
    ]);
    expect(rig.fallbackInserts).toHaveLength(0);
  });

  it('falls back to the durable queue when BullMQ is unavailable', async () => {
    const rig = makeRig({
      enqueueReturns: false,
      followerActorUris: ['a'],
      followerInboxes: { a: { inboxUrl: 'https://a.example/inbox' } },
    });

    await rig.service.deliverToFollowers({ id: 'act1', type: 'Create' }, 'u-alice', 'alice');

    expect(rig.fallbackInserts.map((j) => j.targetInbox)).toEqual(['https://a.example/inbox']);
  });

  it('does nothing when there are no inboxes', async () => {
    const rig = makeRig({ followerActorUris: [] });
    await rig.service.deliverToFollowers({ id: 'act1', type: 'Create' }, 'u-alice', 'alice');
    expect(rig.enqueued).toHaveLength(0);
    expect(rig.fallbackInserts).toHaveLength(0);
  });

  it('skips unsafe inbox URLs instead of enqueueing or falling back', async () => {
    const unsafeGuard = jest.fn(async (url: string) =>
      url.includes('unsafe') ? { ok: false as const, reason: 'blocked' } : { ok: true as const },
    );
    const rig = makeRig({
      followerActorUris: ['a', 'b'],
      followerInboxes: {
        a: { inboxUrl: 'https://unsafe.example/inbox' },
        b: { inboxUrl: 'https://safe.example/inbox' },
      },
      enqueueReturns: false,
      assertSafeInboxUrl: unsafeGuard,
    });

    await rig.service.deliverToFollowers({ id: 'act1', type: 'Create' }, 'u-alice', 'alice');

    expect(unsafeGuard).toHaveBeenCalledTimes(2);
    expect(rig.enqueued.map((j) => j.targetInbox)).toEqual(['https://safe.example/inbox']);
    expect(rig.fallbackInserts.map((j) => j.targetInbox)).toEqual(['https://safe.example/inbox']);
  });

  it('skips follower fan-out to blocked inboxes', async () => {
    const rig = makeRig({
      blockedHosts: ['blocked.example'],
      followerActorUris: ['a', 'b'],
      followerInboxes: {
        a: { inboxUrl: 'https://blocked.example/inbox' },
        b: { inboxUrl: 'https://safe.example/inbox' },
      },
    });

    await rig.service.deliverToFollowers({ id: 'act1', type: 'Create' }, 'u-alice', 'alice');

    expect(rig.enqueued.map((j) => j.targetInbox)).toEqual(['https://safe.example/inbox']);
  });
});

describe('federateActorUpdate', () => {
  it('rebroadcasts the actor as an Update(Person) with AP_CONTEXT to followers', async () => {
    const shared = 'https://shared.example/inbox';
    const rig = makeRig({
      followerActorUris: ['a'],
      followerInboxes: { a: { sharedInboxUrl: shared } },
    });

    await rig.service.federateActorUpdate('u-alice', 'alice');

    expect(rig.enqueued).toHaveLength(1);
    const activity = rig.enqueued[0].activityJson as Record<string, unknown>;
    expect(activity['@context']).toEqual(AP_CONTEXT);
    expect(activity.type).toBe('Update');
    expect(activity.actor).toBe(urls.actor('alice'));
    expect(activity.id).toBe(`${urls.actor('alice')}#updates/${Date.now()}`);
    expect(activity.to).toEqual(['https://www.w3.org/ns/activitystreams#Public']);
    expect(activity.cc).toEqual([`${urls.actor('alice')}/followers`]);
    expect(activity.object).toEqual({ id: urls.actor('alice'), type: 'Person', name: 'Alice' });
  });

  it('is gated on the sharing-consent flag', async () => {
    const rig = makeRig({ sharingEnabled: false, followerActorUris: ['a'] });
    await rig.service.federateActorUpdate('u-alice', 'alice');
    expect(rig.enqueued).toHaveLength(0);
  });
});

describe('federateActorDelete', () => {
  it("sends the actor's own Delete, once per shared inbox, with no consent or profile read", async () => {
    const shared = 'https://shared.example/inbox';
    const rig = makeRig({
      sharingEnabled: false,
      followerActorUris: ['a', 'b'],
      followerInboxes: { a: { sharedInboxUrl: shared }, b: { sharedInboxUrl: shared } },
    });

    await rig.service.federateActorDelete('u-alice', 'alice');

    expect(rig.enqueued).toHaveLength(1);
    expect(rig.enqueued[0].activityJson).toEqual({
      '@context': AP_CONTEXT,
      id: `${urls.actor('alice')}#delete`,
      type: 'Delete',
      actor: urls.actor('alice'),
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      object: urls.actor('alice'),
    });
  });
});

describe('live delivery authorization', () => {
  const activity = {
    type: 'Create',
    actor: 'https://untrusted.example/not-the-sender',
    object: { type: 'Note', content: 'protected' },
  };
  const remoteActorUri = 'https://remote.example/users/bob';
  const actorsByUri = {
    [remoteActorUri]: { uri: remoteActorUri, inboxUrl: 'https://remote.example/inbox' },
  };

  it('uses trusted sender metadata and refuses before signing, sending or enqueueing', async () => {
    const authorizeDelivery = jest.fn(async () => false);
    const rig = makeRig({ authorizeDelivery });
    await expect(
      rig.service.deliverActivity(
        activity,
        'https://remote.example/inbox',
        'canonical-sender',
        'alice',
      ),
    ).rejects.toBeInstanceOf(DeliveryAuthorizationDeniedError);
    await expect(
      rig.service.queueDelivery(activity, 'https://remote.example/inbox', 'canonical-sender'),
    ).rejects.toBeInstanceOf(DeliveryAuthorizationDeniedError);
    expect(authorizeDelivery).toHaveBeenCalledWith({
      activity,
      senderAccountId: 'canonical-sender',
    });
    expect(rig.signatures).toEqual([]);
    expect(rig.deliveredBodies).toEqual([]);
    expect(rig.enqueued).toEqual([]);
    expect(rig.fallbackCreates).toEqual([]);
  });

  it('propagates transient authority failure without disguising it as a denial or send success', async () => {
    const unavailable = new Error('policy service unavailable');
    const rig = makeRig({
      authorizeDelivery: async () => {
        throw unavailable;
      },
    });
    await expect(
      rig.service.deliverActivity(activity, 'https://remote.example/inbox', 'sender', 'alice'),
    ).rejects.toBe(unavailable);
    expect(rig.signatures).toEqual([]);
    expect(rig.deliveredBodies).toEqual([]);
  });

  it('checks internal Follow and Accept paths and does not commit a refused follow', async () => {
    const rig = makeRig({ actorsByUri, authorizeDelivery: async () => false });
    await expect(rig.service.sendFollow('sender', 'alice', remoteActorUri)).rejects.toBeInstanceOf(
      DeliveryAuthorizationDeniedError,
    );
    await expect(
      rig.service.sendAccept('sender', 'alice', 'follow-id', remoteActorUri),
    ).rejects.toBeInstanceOf(DeliveryAuthorizationDeniedError);
    await flush();
    expect(rig.upsertedFollows).toEqual([]);
    expect(rig.refreshedInBackground).toEqual([]);
    expect(rig.signatures).toEqual([]);
    expect(rig.deliveredBodies).toEqual([]);
    expect(rig.enqueued).toEqual([]);
  });

  it('authorizes one fanout once and rechecks a durable delivery after revocation', async () => {
    const authorizeDelivery = jest.fn(async () => true);
    const rig = makeRig({
      authorizeDelivery,
      followerActorUris: ['a', 'b'],
      followerInboxes: {
        a: { inboxUrl: 'https://a.example/inbox' },
        b: { inboxUrl: 'https://b.example/inbox' },
      },
    });
    await rig.service.deliverToFollowers(activity, 'sender', 'alice');
    expect(authorizeDelivery).toHaveBeenCalledTimes(1);
    expect(rig.enqueued).toHaveLength(2);
    authorizeDelivery.mockResolvedValue(false);
    const job = rig.enqueued[0];
    await expect(
      rig.service.deliverActivity(job.activityJson, job.targetInbox, job.senderOxyUserId, 'alice'),
    ).rejects.toBeInstanceOf(DeliveryAuthorizationDeniedError);
    expect(rig.signatures).toEqual([]);
  });

  it('preserves approved adult delivery and checks a Follow once per immediate operation', async () => {
    const authorizeDelivery = jest.fn(async () => true);
    const rig = makeRig({ actorsByUri, authorizeDelivery });
    expect(await rig.service.sendFollow('adult', 'alice', remoteActorUri)).toEqual({
      success: true,
      pending: false,
    });
    await flush();
    expect(authorizeDelivery).toHaveBeenCalledTimes(1);
    expect(rig.deliveredBodies).toHaveLength(1);
    expect(rig.signatures).toHaveLength(1);
  });
});
