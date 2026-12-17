/**
 * `resolveCanonicalUserId` used to be the group read, then the identity read,
 * then (for a group with no external identity) one read per redirect. It is now
 * one statement that answers the first two and the first redirect step, with
 * only a longer chain walking on.
 *
 * The PREVIOUS implementation is kept below as the reference, and both are
 * asked about the same accounts in every shape the identity graph has: a plain
 * account, one with an external identity, a proven pair, redirects of one and
 * two steps, a redirect into a pair, unknown and prototype-named ids. They must
 * answer identically, and the plain account must be one statement.
 */
import { randomUUID } from 'node:crypto';
import { eq, inArray } from '@oxy.so/db/drizzle';
import { connectPostgres, closePostgres, getDb } from '../../config/postgres';
import { users, canonicalUserRedirects, externalIdentities } from '../../db/schema';
import {
  getEquivalentUserIds,
  registerExternalIdentity,
  resolveCanonicalUserId,
} from '../externalIdentityRegistry.service';
import { userService } from '../user.service';
import {
  installStatementRecorder,
  recordStatements,
} from '../../../test-support/statementRecorder';

const name = () => randomUUID().replaceAll('-', '');
beforeAll(async () => {
  await connectPostgres();
  installStatementRecorder();
});
afterAll(closePostgres);

/** The implementation before the fold (`resolveCanonicalGroup(...).canonical`). */
async function previousCanonical(id: string): Promise<string> {
  const db = getDb();
  const group = await getEquivalentUserIds(id, db);
  const [identity] = await db
    .select({ userId: externalIdentities.userId })
    .from(externalIdentities)
    .where(inArray(externalIdentities.userId, group))
    .orderBy(externalIdentities.userId)
    .limit(1);
  if (identity) return identity.userId;
  const seen = new Set<string>();
  let current = id;
  while (!seen.has(current)) {
    seen.add(current);
    const [redirect] = await db
      .select()
      .from(canonicalUserRedirects)
      .where(eq(canonicalUserRedirects.userId, current));
    if (!redirect) return current;
    current = redirect.canonicalUserId;
  }
  throw new Error('Canonical user redirect cycle');
}

async function account() {
  const [row] = await getDb().insert(users).values({ username: name() }).returning();
  return row.id;
}

async function redirect(from: string, to: string) {
  await getDb().insert(canonicalUserRedirects).values({ userId: from, canonicalUserId: to });
}

/** Two external identities proven to be one person (Instagram and Threads). */
async function pair() {
  const handle = name();
  const a = await registerExternalIdentity({
    canonicalAcct: `${handle}@instagram.com`,
    actorUri: `https://instagram.com/ap/actors/${name()}`,
    transportAcct: `${handle}@instagram.com`,
    protocol: 'activitypub',
    stableId: `ig:${name()}`,
    profile: {},
    evidenceLinks: [`https://threads.net/@${handle}`],
  });
  const b = await registerExternalIdentity({
    canonicalAcct: `${handle}@threads.net`,
    actorUri: `https://threads.net/ap/actors/${name()}`,
    transportAcct: `${handle}@threads.net`,
    protocol: 'activitypub',
    stableId: `th:${name()}`,
    profile: {},
    evidenceLinks: [`https://instagram.com/${handle}`],
  });
  return { a: a.identity.userId, b: b.identity.userId };
}

it('answers exactly what the group-then-identity-then-redirects reads answered', async () => {
  const plain = await account();
  const { a, b } = await pair();
  const moved = await account();
  await redirect(moved, plain);
  const movedTwice = await account();
  await redirect(movedTwice, moved);
  const intoPair = await account();
  await redirect(intoPair, b);
  const single = await registerExternalIdentity({
    canonicalAcct: `${name()}@mastodon.social`,
    actorUri: `https://mastodon.social/users/${name()}`,
    transportAcct: `${name()}@mastodon.social`,
    protocol: 'activitypub',
    profile: {},
  });
  const ids = [
    plain,
    a,
    b,
    moved,
    movedTwice,
    intoPair,
    single.identity.userId,
    randomUUID(),
    '__proto__',
    'constructor',
  ];
  for (const id of ids)
    expect([id, await resolveCanonicalUserId(id)]).toEqual([id, await previousCanonical(id)]);
  // And for the reasons the graph says: a pair shares one canonical, a chain ends at its root.
  expect(await resolveCanonicalUserId(a)).toBe(await resolveCanonicalUserId(b));
  expect(await resolveCanonicalUserId(movedTwice)).toBe(plain);
});

it('is one statement for a plain account and for one with an identity, where it was three and two', async () => {
  const plain = await account();
  const { a } = await pair();
  for (const [id, before] of [
    [plain, 3],
    [a, 2],
  ] as const) {
    const previous = await recordStatements(() => previousCanonical(id));
    const folded = await recordStatements(() => resolveCanonicalUserId(id));
    expect(folded.result).toBe(previous.result);
    expect(previous.recording.statements).toHaveLength(before);
    expect(folded.recording.statements).toHaveLength(1);
  }
});

it('walks a redirect chain past its first step with the reads it always took', async () => {
  const root = await account();
  const middle = await account();
  const leaf = await account();
  await redirect(middle, root);
  await redirect(leaf, middle);
  const folded = await recordStatements(() => resolveCanonicalUserId(leaf));
  expect(folded.result).toBe(root);
  // The folded statement covers leaf -> middle; middle -> root and root's
  // absence are the two reads the walk always took after its first step.
  expect(folded.recording.statements).toHaveLength(3);
});

it('reads a profile’s follow counts with one group read, unchanged', async () => {
  const target = await account();
  const { a, b } = await pair();
  const follower = await account();
  const { userFollows } = await import('../../db/schema');
  await getDb()
    .insert(userFollows)
    .values([
      { followerId: follower, followedId: target },
      { followerId: a, followedId: target },
      { followerId: target, followedId: b },
      { followerId: follower, followedId: a },
    ]);
  for (const id of [target, a, b, follower]) {
    const stats = await recordStatements(() => userService.getUserStats(id));
    const groups = await Promise.all([getEquivalentUserIds(id), getEquivalentUserIds(id)]);
    const [followers, following] = await Promise.all([
      getDb().select().from(userFollows).where(inArray(userFollows.followedId, groups[0])),
      getDb().select().from(userFollows).where(inArray(userFollows.followerId, groups[1])),
    ]);
    expect(stats.result).toEqual({ followers: followers.length, following: following.length });
    // One group read, then both counts together.
    expect(stats.recording.statements).toHaveLength(3);
  }
  // The pair counts as one account.
  expect(await userService.getUserStats(a)).toEqual(await userService.getUserStats(b));
});
