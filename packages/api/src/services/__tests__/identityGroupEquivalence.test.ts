/**
 * `external_identity_group_members` (migration 0276) returns exactly the rows of
 * the body it replaced (migration 0161).
 *
 * 0276 walks the identity graph from the seeds instead of deriving every proven
 * link in the database on each call. The old body is kept here as the
 * reference: it is read from 0161's own file and installed under another name,
 * so the comparison is against the SQL that ran in production, not a copy of it.
 *
 * The graph mixes what the walk must follow (mutual fresh claims, verified Meta
 * proofs, redirects, chains through all three) with what it must not (one-way
 * claims, pending or revoked claims, a stale actor on either side, a stable id
 * that does not match, a proof that is pending, revoked, expired, not yet
 * verified or revoked on the identity after it was verified), then a random
 * graph on top. Every seed is compared alone and all of them together.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import {
  canonicalUserRedirects,
  externalIdentities,
  externalIdentityActors,
  externalIdentityClaims,
  externalIdentityMetaProofs,
  users,
} from '../../db/schema';

const REFERENCE = 'external_identity_group_members_reference_0161';
const run = randomUUID().replaceAll('-', '').slice(0, 12);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const fresh = () => new Date();
const stale = () => new Date(Date.now() - 8 * DAY);

beforeAll(async () => {
  await connectPostgres();
  const original = readFileSync(
    join(__dirname, '../../../drizzle/0161_external_identity_group_function.sql'),
    'utf8',
  );
  const renamed = original.replace(
    'CREATE FUNCTION external_identity_group_members(',
    `CREATE OR REPLACE FUNCTION ${REFERENCE}(`,
  );
  if (renamed === original) throw new Error('0161 no longer defines the function this test reads');
  await getDb().execute(sql.raw(renamed));
});

afterAll(async () => {
  await getDb().execute(sql.raw(`DROP FUNCTION IF EXISTS ${REFERENCE}(text[])`));
  await closePostgres();
});

/** One account with one external identity and one actor (more with {@link addActor}). */
interface Account {
  userId: string;
  acct: string;
  actorUri: string;
  stableId: string | null;
}

let counter = 0;
async function account(
  options: { stableId?: string | null; updatedAt?: Date; acct?: string; actorUri?: string } = {},
): Promise<Account> {
  counter += 1;
  const name = `g${run}n${counter}`;
  const acct = options.acct ?? `${name}@example.test`;
  const actorUri = options.actorUri ?? `https://example.test/users/${name}`;
  const stableId = options.stableId === undefined ? `stable:${name}` : options.stableId;
  const [user] = await getDb()
    .insert(users)
    .values({ username: name, color: 'teal', type: 'federated' })
    .returning({ id: users.id });
  await getDb()
    .insert(externalIdentities)
    .values({ canonicalAcct: acct, userId: user.id, network: 'activitypub', stableId });
  await getDb()
    .insert(externalIdentityActors)
    .values({
      actorUri,
      canonicalAcct: acct,
      transportAcct: acct,
      protocol: 'activitypub',
      updatedAt: options.updatedAt ?? fresh(),
    });
  return { userId: user.id, acct, actorUri, stableId };
}

/** A second actor (another transport) for the same identity. */
async function addActor(of: Account, updatedAt: Date): Promise<Account> {
  counter += 1;
  const actorUri = `https://bridge.example.test/actors/${run}/${counter}`;
  await getDb().insert(externalIdentityActors).values({
    actorUri,
    canonicalAcct: of.acct,
    transportAcct: of.acct,
    protocol: 'activitypub',
    updatedAt,
  });
  return { ...of, actorUri };
}

async function claim(
  from: Account,
  to: Account,
  options: {
    state?: 'linked' | 'pending' | 'revoked';
    sourceStableId?: string | null;
    targetStableId?: string | null;
  } = {},
) {
  await getDb()
    .insert(externalIdentityClaims)
    .values({
      actorUri: from.actorUri,
      targetAcct: to.acct,
      sourceStableId: options.sourceStableId === undefined ? from.stableId : options.sourceStableId,
      targetStableId: options.targetStableId === undefined ? to.stableId : options.targetStableId,
      state: options.state ?? 'linked',
    })
    .onConflictDoNothing();
}

async function mutual(a: Account, b: Account) {
  await claim(a, b);
  await claim(b, a);
}

/** An instagram/threads pair as the Meta proof binds them (stable ids included). */
async function metaPair(
  proof: Partial<{
    state: 'verified' | 'pending' | 'revoked';
    verifiedAt: Date;
    expiresAt: Date;
    revokedAt: Date | null;
    instagramRevokedAt: Date | null;
    threadsRevokedAt: Date | null;
  }> = {},
) {
  counter += 1;
  const pk = String(1_000_000 + counter);
  const threadsActorUri = `https://threads.example.test/ap/${run}/${counter}`;
  const instagram = await account({
    stableId: `instagram:pk:${pk}`,
    acct: `ig${run}n${counter}@instagram.example.test`,
  });
  const threads = await account({
    stableId: threadsActorUri,
    acct: `th${run}n${counter}@threads.example.test`,
    actorUri: threadsActorUri,
  });
  const verifiedAt = proof.verifiedAt ?? new Date(Date.now() - HOUR);
  await getDb()
    .insert(externalIdentityMetaProofs)
    .values({
      instagramActorUri: instagram.actorUri,
      threadsActorUri: threads.actorUri,
      instagramAcct: instagram.acct,
      threadsAcct: threads.acct,
      instagramPk: pk,
      instagramGraphId: pk,
      threadsWebPk: pk,
      instagramProfileUrl: `https://instagram.example.test/${counter}`,
      threadsProfileUrl: threadsActorUri,
      policyVersion: 'meta-profile-badges-2026-09-13-v1',
      instagramDocumentHash: 'a'.repeat(64),
      threadsDocumentHash: 'b'.repeat(64),
      evidenceDigest: 'c'.repeat(64),
      state: proof.state ?? 'verified',
      verifiedAt,
      expiresAt: proof.expiresAt ?? new Date(verifiedAt.getTime() + 20 * HOUR),
      revokedAt: proof.revokedAt ?? null,
    });
  for (const [side, revokedAt] of [
    [instagram, proof.instagramRevokedAt],
    [threads, proof.threadsRevokedAt],
  ] as const) {
    if (revokedAt) {
      await getDb()
        .update(externalIdentities)
        .set({ metaProofRevokedAt: revokedAt })
        .where(sql`${externalIdentities.canonicalAcct} = ${side.acct}`);
    }
  }
  return { instagram, threads };
}

async function plainUser(): Promise<string> {
  counter += 1;
  const [user] = await getDb()
    .insert(users)
    .values({ username: `p${run}n${counter}`, color: 'teal' })
    .returning({ id: users.id });
  return user.id;
}

async function redirect(from: string, to: string) {
  await getDb().insert(canonicalUserRedirects).values({ userId: from, canonicalUserId: to });
}

type Row = { root_id: string; user_id: string };
async function members(fn: string, seeds: string[]): Promise<string[]> {
  const rows = await getDb().execute<Row>(
    sql`select root_id, user_id from ${sql.raw(fn)}(${sql.param(seeds)}::text[])`,
  );
  return rows.map((row) => `${row.root_id} -> ${row.user_id}`).sort();
}

/** A small deterministic PRNG (mulberry32), so a failure reproduces. */
function prng(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

it('returns the rows of the 0161 body for every seed, alone and together', async () => {
  const seeds: string[] = [];
  const keep = (...ids: string[]) => seeds.push(...ids);

  // A mutual, fresh pair: linked, from either side.
  const a = await account();
  const b = await account();
  await mutual(a, b);
  keep(a.userId, b.userId);

  // A chain of four through mutual claims, its far end joined to a Meta pair,
  // and a plain account redirected into the middle of it.
  const chain = [await account(), await account(), await account(), await account()];
  for (let i = 0; i + 1 < chain.length; i++) await mutual(chain[i], chain[i + 1]);
  const pair = await metaPair();
  await mutual(chain[3], pair.threads);
  const intoChain = await plainUser();
  await redirect(intoChain, chain[1].userId);
  keep(...chain.map((c) => c.userId), pair.instagram.userId, pair.threads.userId, intoChain);

  // What must not link.
  const oneWayFrom = await account();
  const oneWayTo = await account();
  await claim(oneWayFrom, oneWayTo);
  const pendingFrom = await account();
  const pendingTo = await account();
  await claim(pendingFrom, pendingTo);
  await claim(pendingTo, pendingFrom, { state: 'pending' });
  const revokedFrom = await account();
  const revokedTo = await account();
  await claim(revokedFrom, revokedTo, { state: 'revoked' });
  await claim(revokedTo, revokedFrom);
  const staleSide = await account({ updatedAt: stale() });
  const freshSide = await account();
  await mutual(staleSide, freshSide);
  const mismatchA = await account();
  const mismatchB = await account();
  await claim(mismatchA, mismatchB, { targetStableId: 'stable:someone-else' });
  await claim(mismatchB, mismatchA);
  const noStableA = await account({ stableId: null });
  const noStableB = await account();
  await mutual(noStableA, noStableB);
  keep(
    ...[oneWayFrom, oneWayTo, pendingFrom, pendingTo, revokedFrom, revokedTo].map((x) => x.userId),
    ...[staleSide, freshSide, mismatchA, mismatchB, noStableA, noStableB].map((x) => x.userId),
  );

  // Two actors for one identity: a stale one and a fresh one; the fresh one links.
  const twoActors = await account({ updatedAt: stale() });
  const twoActorsFresh = await addActor(twoActors, fresh());
  const partner = await account();
  await mutual(twoActorsFresh, partner);
  // And the stale actor's own claim with a fresh partner, which must not link.
  const staleActorPartner = await account();
  await mutual({ ...twoActors }, staleActorPartner);
  keep(twoActors.userId, partner.userId, staleActorPartner.userId);

  // A claim from an identity to itself.
  const selfClaim = await account();
  await claim(selfClaim, selfClaim);
  keep(selfClaim.userId);

  // Meta proofs that must not link, and one revoked on the identity BEFORE it was verified (links).
  const now = Date.now();
  const proofs = [
    await metaPair({ state: 'pending' }),
    await metaPair({ state: 'revoked' }),
    await metaPair({ revokedAt: new Date(now - HOUR / 2) }),
    await metaPair({ verifiedAt: new Date(now - 30 * HOUR), expiresAt: new Date(now - 6 * HOUR) }),
    await metaPair({ verifiedAt: new Date(now + HOUR), expiresAt: new Date(now + 2 * HOUR) }),
    await metaPair({ instagramRevokedAt: new Date(now) }),
    await metaPair({ threadsRevokedAt: new Date(now) }),
    await metaPair({ instagramRevokedAt: new Date(now - 2 * HOUR) }),
  ];
  for (const proof of proofs) keep(proof.instagram.userId, proof.threads.userId);

  // Redirects: one step, two steps, and into a pair.
  const r1 = await plainUser();
  const r2 = await plainUser();
  const r3 = await plainUser();
  await redirect(r1, r2);
  await redirect(r2, r3);
  const intoPair = await plainUser();
  await redirect(intoPair, a.userId);
  keep(r1, r2, r3, intoPair);

  // A random graph on top.
  const random = prng(273);
  const nodes: Account[] = [];
  for (let i = 0; i < 40; i++) {
    nodes.push(await account({ updatedAt: random() < 0.15 ? stale() : fresh() }));
  }
  for (let i = 0; i < 70; i++) {
    const from = nodes[Math.floor(random() * nodes.length)];
    const to = nodes[Math.floor(random() * nodes.length)];
    const roll = random();
    if (roll < 0.55) await mutual(from, to);
    else if (roll < 0.7) await claim(from, to);
    else if (roll < 0.8) await claim(from, to, { state: 'pending' });
    else if (roll < 0.9) await claim(from, to, { targetStableId: null });
    else {
      await claim(from, to);
      await claim(to, from, { state: 'revoked' });
    }
  }
  for (let i = 0; i < 4; i++) {
    const meta = await metaPair();
    await mutual(meta.instagram, nodes[Math.floor(random() * nodes.length)]);
    await mutual(meta.threads, nodes[Math.floor(random() * nodes.length)]);
    keep(meta.instagram.userId, meta.threads.userId);
  }
  for (let i = 0; i < 6; i++) {
    const from = await plainUser();
    await redirect(from, nodes[Math.floor(random() * nodes.length)].userId);
    keep(from);
  }
  keep(...nodes.map((n) => n.userId));
  keep(`missing-${run}`);

  let linked = 0;
  for (const seed of seeds) {
    const expected = await members(REFERENCE, [seed]);
    expect({ seed, rows: await members('external_identity_group_members', [seed]) }).toEqual({
      seed,
      rows: expected,
    });
    linked += expected.length > 1 ? 1 : 0;
  }
  // The graph is not trivially empty: plenty of seeds have a group beyond themselves.
  expect(linked).toBeGreaterThan(30);

  // Together (people search passes many seeds), with a duplicate seed.
  const together = [...seeds, seeds[0]];
  expect(await members('external_identity_group_members', together)).toEqual(
    await members(REFERENCE, together),
  );
  expect(await members('external_identity_group_members', [])).toEqual([]);

  // The expected links are there (the reference agreeing on an empty graph would prove nothing).
  const ofA = await members('external_identity_group_members', [a.userId]);
  expect(ofA).toEqual([`${a.userId} -> ${a.userId}`, `${a.userId} -> ${b.userId}`].sort());
  const ofIntoChain = await members('external_identity_group_members', [intoChain]);
  expect(ofIntoChain).toHaveLength(6);
  expect(await members('external_identity_group_members', [oneWayFrom.userId])).toHaveLength(1);
  expect(await members('external_identity_group_members', [staleSide.userId])).toHaveLength(1);
});

it('pins the generic plan, so a call is not planned again every time', async () => {
  const [row] = await getDb().execute<{ config: string[] | null }>(sql`
    select proconfig as config from pg_proc where proname = 'external_identity_group_members'`);
  expect(row.config).toEqual(['plan_cache_mode=force_generic_plan']);
});
