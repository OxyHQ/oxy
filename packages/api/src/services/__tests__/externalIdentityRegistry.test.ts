import { randomUUID } from 'node:crypto';
import { eq, sql } from '@oxy.so/db/drizzle';
import { PgDatabase } from '@oxy.so/db/drizzle/pg-core';
import { connectPostgres, closePostgres, getDb } from '../../config/postgres';
import {
  registerExternalIdentity,
  getEquivalentUserIds,
  lookupExternalIdentity,
  resolveCanonicalUserId,
  getExternalIdentitiesForUser,
  linkedSourceAcct,
} from '../externalIdentityRegistry.service';
import { canonicalUserRedirects, externalIdentityActors } from '../../db/schema/externalIdentities';
import { users } from '../../db/schema/users';
import { blocks } from '../../db/schema/blocks';
import { restrictions } from '../../db/schema/restrictions';
import { userFollows } from '../../db/schema/userFollows';
beforeAll(connectPostgres);
afterAll(closePostgres);
const name = () => randomUUID().replaceAll('-', '');
function input(acct: string, actor = `https://bridge.example/users/${acct}`) {
  return {
    canonicalAcct: acct,
    actorUri: actor,
    transportAcct: `${acct}@bridge.example`,
    protocol: 'activitypub',
    profile: { displayName: 'External person' },
  };
}
it('writes a new federated account once, born with the profile a refresh would write', async () => {
  const acct = `${name()}@social.example`;
  const updates = jest.spyOn(PgDatabase.prototype, 'update');
  const userUpdates = () => updates.mock.calls.filter(([table]) => table === users).length;
  try {
    const { userId } = await registerExternalIdentity(input(acct));
    // No `UPDATE users` follows the insert of a fresh account.
    expect(userUpdates()).toBe(0);
    const [row] = await getDb()
      .select({
        username: users.username,
        type: users.type,
        federationDomain: users.federationDomain,
        nameFirst: users.nameFirst,
        nameDisplay: users.nameDisplay,
        avatar: users.avatar,
        federationLastResolvedAt: users.federationLastResolvedAt,
      })
      .from(users)
      .where(eq(users.id, userId));
    expect(row).toMatchObject({
      username: acct,
      type: 'federated',
      federationDomain: 'social.example',
      nameFirst: 'External person',
      nameDisplay: 'External person',
      avatar: null,
    });
    expect(row.federationLastResolvedAt).toBeInstanceOf(Date);

    // A later registration of the same identity is a refresh, and does update.
    await registerExternalIdentity({ ...input(acct), profile: { displayName: 'Renamed' } });
    expect(userUpdates()).toBe(1);
    const [refreshed] = await getDb()
      .select({ nameDisplay: users.nameDisplay })
      .from(users)
      .where(eq(users.id, userId));
    expect(refreshed.nameDisplay).toBe('Renamed');
  } finally {
    updates.mockRestore();
  }
});
it('concurrent bridge aliases converge while independent same handles stay separate', async () => {
  const handle = name();
  const a = input(`${handle}@instagram.com`);
  const b = input(a.canonicalAcct, `https://other.example/users/${handle}`);
  const [first, second] = await Promise.all([
    registerExternalIdentity(a),
    registerExternalIdentity(b),
  ]);
  expect(first.userId).toBe(second.userId);
  expect(await lookupExternalIdentity(b.actorUri)).toBe(first.userId);
  expect(await getExternalIdentitiesForUser(first.userId)).toHaveLength(2);
  const unrelated = await registerExternalIdentity(input(`${handle}@threads.net`));
  expect(unrelated.userId).not.toBe(first.userId);
});
it('requires immutable identities as well as reciprocal links; revokes safely', async () => {
  const handle = name();
  const a = {
    ...input(`${handle}@instagram.com`),
    evidenceLinks: [`https://threads.net/@${handle}`],
  };
  const b = {
    ...input(`${handle}@threads.net`),
    evidenceLinks: [`https://instagram.com/${handle}`],
  };
  const first = await registerExternalIdentity(a);
  await registerExternalIdentity(b);
  expect(await getEquivalentUserIds(first.userId)).toEqual([first.userId]);
  const pinnedA = { ...a, stableId: `instagram:${name()}` };
  const pinnedB = { ...b, stableId: `threads:${name()}` };
  await registerExternalIdentity(pinnedA);
  const second = await registerExternalIdentity(pinnedB);
  const ids = await getEquivalentUserIds(first.userId);
  expect(ids).toHaveLength(2);
  expect(second.userId).toBe([...ids].sort()[0]);
  expect(
    new Set((await getExternalIdentitiesForUser(first.userId)).map((row) => row.sourceUserId)).size,
  ).toBe(2);
  await registerExternalIdentity({ ...pinnedA, evidenceLinks: [] });
  expect(await getEquivalentUserIds(first.userId)).toEqual([first.userId]);
});
it('expires evidence and refuses changed stable owners', async () => {
  const handle = name();
  const a = {
    ...input(`${handle}@instagram.com`),
    stableId: `instagram:${name()}`,
    evidenceLinks: [`https://threads.net/@${handle}`],
  };
  const b = {
    ...input(`${handle}@threads.net`),
    stableId: `threads:${name()}`,
    evidenceLinks: [`https://instagram.com/${handle}`],
  };
  const first = await registerExternalIdentity(a);
  await registerExternalIdentity(b);
  await getDb()
    .update(externalIdentityActors)
    .set({ updatedAt: sql`now() - interval '8 days'` })
    .where(eq(externalIdentityActors.actorUri, a.actorUri));
  expect(await getEquivalentUserIds(first.userId)).toEqual([first.userId]);
  await registerExternalIdentity(a);
  // 409 through `asyncHandler`, never an unexpected-error 500 in the route log.
  await expect(registerExternalIdentity({ ...a, stableId: 'new-owner' })).rejects.toMatchObject({
    statusCode: 409,
    message: expect.stringContaining('stable identity changed'),
  });
  expect(await getEquivalentUserIds(first.userId)).toEqual([first.userId]);
});
it('preserves legacy moderation and follows when transports converge', async () => {
  const handle = name();
  const canonical = await registerExternalIdentity(input(`${handle}@instagram.com`));
  const actor = `https://old.example/users/${handle}`;
  const [legacy] = await getDb()
    .insert(users)
    .values({ username: `${handle}@old.example`, type: 'federated', federationActorUri: actor })
    .returning();
  const [viewer] = await getDb().insert(users).values({ username: name() }).returning();
  await getDb().insert(blocks).values({ userId: viewer.id, blockedId: legacy.id });
  await getDb().insert(restrictions).values({ userId: legacy.id, restrictedId: viewer.id });
  await getDb().insert(userFollows).values({ followerId: viewer.id, followedId: legacy.id });
  await registerExternalIdentity(input(`${handle}@instagram.com`, actor));
  expect(await resolveCanonicalUserId(legacy.id)).toBe(canonical.userId);
  expect(
    await getDb().select().from(blocks).where(eq(blocks.blockedId, canonical.userId)),
  ).toHaveLength(1);
  expect(
    await getDb().select().from(restrictions).where(eq(restrictions.userId, canonical.userId)),
  ).toHaveLength(1);
  expect(
    await getDb().select().from(userFollows).where(eq(userFollows.followedId, canonical.userId)),
  ).toHaveLength(1);
  expect(await getDb().select().from(users).where(eq(users.id, legacy.id))).toHaveLength(1);
});
it('rejects lookalike domains and arbitrary text as source links', () => {
  expect(linkedSourceAcct('https://instagram.com.evil.example/person')).toBeNull();
  expect(linkedSourceAcct('hello @person@instagram.com')).toBeNull();
  expect(linkedSourceAcct('https://instagram.com@evil.example/person')).toBeNull();
});

it('a fresh source losing immutable proof cannot renew historical equivalence', async () => {
  const handle = name();
  const a = {
    ...input(`${handle}@instagram.com`),
    stableId: `ig:${name()}`,
    evidenceLinks: [`https://threads.net/@${handle}`],
  };
  const b = {
    ...input(`${handle}@threads.net`),
    stableId: `th:${name()}`,
    evidenceLinks: [`https://instagram.com/${handle}`],
  };
  const first = await registerExternalIdentity(a);
  await registerExternalIdentity(b);
  expect(await getEquivalentUserIds(first.userId)).toHaveLength(2);
  await registerExternalIdentity({ ...a, stableId: undefined });
  expect(await getEquivalentUserIds(first.userId)).toEqual([first.userId]);
  await registerExternalIdentity(b);
  expect(await getEquivalentUserIds(first.userId)).toEqual([first.userId]);
});

it('cannot claim or rewrite a non-federated account through an actor collision', async () => {
  const actorUri = `https://source.example/actor/${name()}`;
  const [local] = await getDb()
    .insert(users)
    .values({ username: name(), federationActorUri: actorUri, nameFirst: 'Local person' })
    .returning();
  await expect(
    registerExternalIdentity(input(`${name()}@instagram.com`, actorUri)),
  ).rejects.toMatchObject({ statusCode: 409 });
  const [unchanged] = await getDb().select().from(users).where(eq(users.id, local.id));
  expect(unchanged.type).toBe('local');
  expect(unchanged.nameFirst).toBe('Local person');
});

it('refuses a recycled handle with a contradictory source profile before merging history', async () => {
  const first = input(`${name()}@instagram.com`);
  const original = await registerExternalIdentity(first);
  const second = {
    ...input(first.canonicalAcct, `https://other.example/users/${name()}`),
    profile: { displayName: 'Different owner' },
  };
  await expect(registerExternalIdentity(second)).rejects.toMatchObject({ statusCode: 409 });
  expect(await lookupExternalIdentity(second.actorUri)).toBeNull();
  expect(await getExternalIdentitiesForUser(original.userId)).toHaveLength(1);
});

it('does not adopt a migrated native DID from its recycled handle', async () => {
  const acct = `${name()}@bsky.social`;
  const did = `did:plc:${name()}`;
  const [original] = await getDb()
    .insert(users)
    .values({ username: acct, type: 'federated', federationActorUri: did })
    .returning();
  const incoming = {
    ...input(acct, `https://bsky.brid.gy/ap/${name()}`),
    stableId: `did:plc:${name()}`,
  };
  await expect(registerExternalIdentity(incoming)).rejects.toMatchObject({ statusCode: 409 });
  expect(await lookupExternalIdentity(incoming.actorUri)).toBeNull();
  const verified = await registerExternalIdentity({ ...incoming, stableId: did });
  expect(verified.userId).toBe(original.id);
});

it('requires immutable ownership when attaching a new transport to a stable identity', async () => {
  const first = { ...input(`${name()}@bsky.social`), stableId: `did:plc:${name()}` };
  const original = await registerExternalIdentity(first);
  const next = input(first.canonicalAcct, `https://other.example/users/${name()}`);
  await expect(registerExternalIdentity(next)).rejects.toMatchObject({ statusCode: 409 });
  expect((await registerExternalIdentity({ ...next, stableId: first.stableId })).userId).toBe(
    original.userId,
  );
});

it('refuses contradictory named legacy profiles before creating a registry entry', async () => {
  const acct = `${name()}@x.com`;
  await getDb()
    .insert(users)
    .values({
      username: acct,
      type: 'federated',
      federationActorUri: `https://old.example/${name()}`,
      nameFirst: 'Previous owner',
    });
  const next = input(acct);
  await expect(registerExternalIdentity(next)).rejects.toMatchObject({ statusCode: 409 });
  expect(await lookupExternalIdentity(acct)).toBeNull();
});

it('bounds persisted source claims and excludes unrelated or unsafe source URLs', async () => {
  const links = Array.from({ length: 40 }, (_, i) => `https://threads.net/@person${i}`);
  const registered = await registerExternalIdentity({
    ...input(`${name()}@instagram.com`),
    evidenceLinks: [
      'https://user:secret@threads.net/@person',
      'https://unrelated.example/person',
      `https://threads.net/@${'x'.repeat(2100)}`,
      ...links,
      ...links,
    ],
  });
  expect(registered.identity.evidenceLinks).toEqual(links.slice(0, 32));
});

it('follows a source rename on an actor whose URI carries its stable ID', async () => {
  const did = `did:plc:${name()}`;
  const actorUri = `https://bsky.brid.gy/ap/${did}`;
  // A legacy identity recorded before stable IDs were persisted.
  const oldAcct = `${name()}@bsky.social`;
  const newAcct = `${name()}@bsky.social`;
  const legacy = await registerExternalIdentity(input(oldAcct, actorUri));
  const renamed = await registerExternalIdentity({ ...input(newAcct, actorUri), stableId: did });
  expect(renamed.userId).toBe(legacy.userId);
  expect(await lookupExternalIdentity(newAcct)).toBe(legacy.userId);
  expect(await lookupExternalIdentity(oldAcct)).toBeNull();
  expect(await getExternalIdentitiesForUser(legacy.userId)).toHaveLength(1);
});

it('does not treat a stable ID absent from the actor URI as a rename of a legacy identity', async () => {
  const actorUri = `https://bsky.brid.gy/ap/${name()}`;
  await registerExternalIdentity(input(`${name()}@bsky.social`, actorUri));
  await expect(
    registerExternalIdentity({
      ...input(`${name()}@bsky.social`, actorUri),
      stableId: `did:plc:${name()}`,
    }),
  ).rejects.toMatchObject({
    statusCode: 409,
    message: 'Actor already belongs to another external identity',
  });
});

it('refuses with 409 a transport-only observation of an actor bound to a derived identity', async () => {
  // A fetch where bridge derivation failed names only the transport account.
  // It is not evidence the actor still names the derived subject, so it neither
  // rebinds the actor nor is a server error; the existing binding is untouched.
  const local = name();
  const actorUri = `https://bsky.brid.gy/ap/${local}`;
  const transportAcct = `${local}.bsky.social@bsky.brid.gy`;
  const derived = await registerExternalIdentity({
    ...input(`${local}@bsky.social`, actorUri),
    transportAcct,
  });
  await expect(
    registerExternalIdentity({ ...input(transportAcct, actorUri), transportAcct }),
  ).rejects.toMatchObject({
    statusCode: 409,
    message: 'Actor already belongs to another external identity',
  });
  expect(await lookupExternalIdentity(actorUri)).toBe(derived.userId);
  expect(
    (await getExternalIdentitiesForUser(derived.userId)).map((row) => row.canonicalAcct),
  ).toEqual([`${local}@bsky.social`]);
});

it('follows a rename from a legacy bridge-domain identity to the derived network', async () => {
  const did = `did:plc:${name()}`;
  const actorUri = `https://bsky.brid.gy/ap/${did}`;
  const legacy = await registerExternalIdentity(input(`${name()}@bsky.brid.gy`, actorUri));
  const newAcct = `${name()}@bsky.social`;
  const renamed = await registerExternalIdentity({ ...input(newAcct, actorUri), stableId: did });
  expect(renamed.userId).toBe(legacy.userId);
  expect(await lookupExternalIdentity(newAcct)).toBe(legacy.userId);
});

/** Hold the registry lock in SHARED mode until `release()` and run `during` meanwhile. */
async function whileRegistryLockedShared<T>(during: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked!: () => void;
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const holder = getDb().transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock_shared(hashtext('external-identity-registry'))`,
    );
    locked();
    await released;
  });
  await isLocked;
  try {
    return await during();
  } finally {
    release();
    await holder;
  }
}
const settles = (work: Promise<unknown>, ms: number) => {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(resolve, ms, false);
    }),
  ]).finally(() => clearTimeout(timer));
};

it('re-registering a settled identity runs beside other refreshes (shared registry lock)', async () => {
  const acct = `${name()}@social.example`;
  const first = await registerExternalIdentity(input(acct));
  await whileRegistryLockedShared(async () => {
    const refresh = registerExternalIdentity(input(acct));
    expect(await settles(refresh, 3000)).toBe(true);
    expect((await refresh).userId).toBe(first.userId);
  });
});

it('a new identity still takes the exclusive registry lock and waits for every refresh', async () => {
  const fresh = `${name()}@social.example`;
  let creation!: Promise<unknown>;
  await whileRegistryLockedShared(async () => {
    creation = registerExternalIdentity(input(fresh));
    expect(await settles(creation, 1500)).toBe(false);
  });
  await creation;
  expect(await lookupExternalIdentity(fresh)).not.toBeNull();
});

it('an Instagram or Threads identity keeps the exclusive lock even when already registered', async () => {
  const acct = `${name()}@threads.net`;
  await registerExternalIdentity(input(acct));
  let again!: Promise<unknown>;
  await whileRegistryLockedShared(async () => {
    again = registerExternalIdentity(input(acct));
    expect(await settles(again, 1500)).toBe(false);
  });
  await again;
});

/** Hold `FOR KEY SHARE` (the lock every foreign-key check takes) on an account's three rows. */
async function whileKeySharedByForeignKeyChecks<T>(
  acct: string,
  actorUri: string,
  userId: string,
  during: () => Promise<T>,
): Promise<T> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked!: () => void;
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const holder = getDb().transaction(async (tx) => {
    await tx.execute(sql`select 1 from users where id = ${userId} for key share`);
    await tx.execute(
      sql`select 1 from external_identities where canonical_acct = ${acct} for key share`,
    );
    await tx.execute(
      sql`select 1 from external_identity_actors where actor_uri = ${actorUri} for key share`,
    );
    locked();
    await released;
  });
  await isLocked;
  try {
    return await during();
  } finally {
    release();
    await holder;
  }
}

describe('registration reports whether it changed anything (`changed`)', () => {
  it('a refresh never waits on foreign-key checks of its rows (locks are NO KEY UPDATE)', async () => {
    const acct = `${name()}@social.example`;
    const first = await registerExternalIdentity(input(acct));
    const actor = `https://bridge.example/users/${acct}`;
    await whileKeySharedByForeignKeyChecks(acct, actor, first.identity.userId, async () => {
      // A real change, so every compared row is written.
      const refresh = registerExternalIdentity({
        ...input(acct),
        transportAcct: `${name()}@bridge.example`,
        profile: { displayName: 'Renamed person' },
      });
      expect(await settles(refresh, 3000)).toBe(true);
      expect((await refresh).changed).toBe(true);
    });
  });

  it('a new account is a change; the identical refresh after it is not', async () => {
    const acct = `${name()}@social.example`;
    expect((await registerExternalIdentity(input(acct))).changed).toBe(true);
    expect((await registerExternalIdentity(input(acct))).changed).toBe(false);
  });

  it('merging a legacy transport account is a change; once merged, the same refresh is not', async () => {
    const handle = name();
    await registerExternalIdentity(input(`${handle}@instagram.com`));
    const actor = `https://old.example/users/${handle}`;
    const [legacy] = await getDb()
      .insert(users)
      .values({ username: `${handle}@old.example`, type: 'federated', federationActorUri: actor })
      .returning({ id: users.id });

    const merged = await registerExternalIdentity(input(`${handle}@instagram.com`, actor));
    expect(merged.changed).toBe(true);
    // The id folded away is reported, so the caller can publish it.
    expect(merged.mergedUserIds).toEqual([legacy.id]);
    const again = await registerExternalIdentity(input(`${handle}@instagram.com`, actor));
    expect(again.changed).toBe(false);
    expect(again.mergedUserIds).toEqual([]);
  });

  it('a merge reports every id whose redirect it moved, and only on the merge', async () => {
    const handle = name();
    const canonical = await registerExternalIdentity(input(`${handle}@instagram.com`));
    const actor = `https://old.example/users/${handle}`;
    const [legacy, older] = await getDb()
      .insert(users)
      .values([
        { username: `${handle}@old.example`, type: 'federated', federationActorUri: actor },
        { username: `${handle}@older.example`, type: 'federated' },
      ])
      .returning({ id: users.id });
    await getDb()
      .insert(canonicalUserRedirects)
      .values({ userId: older.id, canonicalUserId: legacy.id });

    const merged = await registerExternalIdentity(input(`${handle}@instagram.com`, actor));
    expect([...merged.mergedUserIds].sort()).toEqual([legacy.id, older.id].sort());
    expect(await resolveCanonicalUserId(older.id)).toBe(canonical.userId);
    expect(
      (await registerExternalIdentity(input(`${handle}@instagram.com`, actor))).mergedUserIds,
    ).toEqual([]);
  });

  it('a registration without a merge reports no merged ids', async () => {
    const acct = `${name()}@social.example`;
    expect((await registerExternalIdentity(input(acct))).mergedUserIds).toEqual([]);
    expect(
      (await registerExternalIdentity({ ...input(acct), profile: { displayName: 'Renamed' } }))
        .mergedUserIds,
    ).toEqual([]);
  });

  it('a source rename is a change', async () => {
    const did = `did:plc:${name()}`;
    const actorUri = `https://bsky.brid.gy/ap/${did}`;
    await registerExternalIdentity(input(`${name()}@bsky.social`, actorUri));

    const renamed = await registerExternalIdentity({
      ...input(`${name()}@bsky.social`, actorUri),
      stableId: did,
    });
    expect(renamed.changed).toBe(true);
  });

  it('a revoked claim is a change, and claim writes on Instagram/Threads always count', async () => {
    const handle = name();
    const claiming = {
      ...input(`${handle}@instagram.com`),
      evidenceLinks: [`https://threads.net/@${handle}`],
    };
    await registerExternalIdentity(claiming);
    // The claim is rewritten on every Instagram/Threads registration: not compared, counted.
    expect((await registerExternalIdentity(claiming)).changed).toBe(true);
    // The source stopped claiming the account: the claim is revoked.
    expect((await registerExternalIdentity({ ...claiming, evidenceLinks: [] })).changed).toBe(true);
  });

  it('a deferred Instagram owner refresh writes nothing and reports no change', async () => {
    const acct = `${name()}@instagram.com`;
    const pinned = { ...input(acct), stableId: `instagram:pk:${Date.now()}` };
    expect((await registerExternalIdentity(pinned)).changed).toBe(true);

    const deferred = await registerExternalIdentity({ ...pinned, profile: { displayName: 'New' } });
    expect(deferred).toMatchObject({ deferredInstagramOwnerRefresh: true, changed: false });
    const [row] = await getDb()
      .select({ nameFirst: users.nameFirst, nameDisplay: users.nameDisplay })
      .from(users)
      .where(eq(users.id, deferred.identity.userId));
    expect(row.nameDisplay ?? row.nameFirst).not.toBe('New');
  });
});
