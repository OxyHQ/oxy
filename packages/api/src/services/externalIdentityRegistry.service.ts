import { avatarKeepingMirror } from '../utils/federatedAvatar';
import { sameObservedRow, updateUserObserved } from '../utils/observedUserWrite';
import { ConflictError } from '../utils/error';
import { and, eq, inArray, ne, or, sql, type SQL } from '@oxy.so/db/drizzle';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../config/postgres';
import {
  canonicalUserRedirects,
  externalIdentities,
  externalIdentityActors,
  externalIdentityClaims,
} from '../db/schema/externalIdentities';
import { users, type AccountKind } from '../db/schema/users';
import type { Pronouns } from '@oxy.so/contracts';
import { cleanAccountName, untrustedNameColumns } from '../utils/displayNameSanitize';
import { insertAccount } from './accountCreation.service';
import { externalIdentityInstagramPins } from '../db/schema/externalIdentityMetaProofs';
import { revokeMetaIdentityProof } from './federation/metaIdentityProofRegistry.service';
import {
  INSTAGRAM_GRAPH_PROTOCOL,
  instagramGraphUserIdFromActorUri,
} from './federation/instagramGraph';
import { blocks } from '../db/schema/blocks';
import { restrictions } from '../db/schema/restrictions';
import { userFollows } from '../db/schema/userFollows';
import { followTargets } from '../db/schema/followTargets';
import { followRelationships } from '../db/schema/followRelationships';
import { followApplicationOverrides } from '../db/schema/followApplicationOverrides';

export interface RegisterExternalIdentityInput {
  canonicalAcct: string;
  actorUri: string;
  transportAcct: string;
  protocol: string;
  /**
   * Text only. The source picture is deliberately absent: `users.avatar` holds an
   * Oxy Cloud file id or nothing, and only the avatar mirror writes it (see
   * `FederationService.mirrorFederatedAvatar`).
   */
  profile: {
    /** The source's own display string, UNCLEANED: the registry cleans it by `kind`. */
    displayName?: string;
    bio?: string;
    /**
     * The account kind the source declares (an ActivityPub actor's `type`, read
     * through `accountKindForActor`). Absent when the source has no such notion
     * (atproto, Instagram Graph): the stored kind is then kept.
     */
    kind?: AccountKind;
    /**
     * The closed pronoun the source's "Pronouns" field names. Only a person
     * account holds one; any other kind is stored `unspecified`.
     */
    pronouns?: Pronouns;
  };
  /** Only source-controlled, verified rel=me / alsoKnownAs links, never biography text. */
  evidenceLinks?: string[];
  stableId?: string;
  /** Internal proof already persisted by the source verifier, never caller profile hints. */
  verifiedInstagramPin?: { documentHash: string; verifiedAt: string };
}

export function normalizeExternalAcct(value: string): string {
  return value.trim().replace(/^@/, '').toLowerCase();
}

async function resolvePhysicalUserId(
  id: string,
  db: DatabaseOrTransaction = getDb(),
  /** The first step, when the caller already read `id`'s redirect (`null`: it has none). */
  firstStep?: { canonicalUserId: string } | null,
): Promise<string> {
  const seen = new Set<string>();
  let known = firstStep;
  while (!seen.has(id)) {
    seen.add(id);
    const redirect =
      known !== undefined
        ? known
        : (
            await db
              .select()
              .from(canonicalUserRedirects)
              .where(eq(canonicalUserRedirects.userId, id))
          )[0];
    known = undefined;
    if (!redirect) return id;
    id = redirect.canonicalUserId;
  }
  throw new Error('Canonical user redirect cycle');
}

export async function lookupExternalIdentity(value: string): Promise<string | null> {
  const db = getDb();
  const [identity] = await db
    .select({ userId: externalIdentities.userId })
    .from(externalIdentities)
    .where(eq(externalIdentities.canonicalAcct, normalizeExternalAcct(value)));
  if (identity) return resolveCanonicalUserId(identity.userId, db);
  const [actor] = await db
    .select({ userId: externalIdentities.userId })
    .from(externalIdentityActors)
    .innerJoin(
      externalIdentities,
      eq(externalIdentities.canonicalAcct, externalIdentityActors.canonicalAcct),
    )
    .where(
      or(
        eq(externalIdentityActors.actorUri, value),
        eq(externalIdentityActors.transportAcct, normalizeExternalAcct(value)),
      ),
    );
  return actor ? resolveCanonicalUserId(actor.userId, db) : null;
}

/**
 * One SQL identity graph for hydration, graph checks, search, and pagination:
 * `(root_id, user_id)` for every member of each seed's group. The graph lives in
 * the `external_identity_group_members` function (migration 0161) so Postgres
 * keeps its plan per connection instead of planning it on every user read. It
 * walks from the seeds (0276): its cost is the size of the groups asked for,
 * not the number of claims in the database.
 */
function externalIdentityGroupMembers(seedIds: SQL): SQL {
  return sql`external_identity_group_members(${seedIds})`;
}

/**
 * SHA-256 of the body of `external_identity_group_members` that
 * {@link identityGroupCandidatesQuery} was written against. A migration that
 * changes the function fails the test that compares them: read the new body,
 * add to the candidates every account it can now link, then put its digest here.
 *
 * 0276 rewrote the body to walk from the seeds; it links exactly the accounts
 * 0161 did (`identityGroupEquivalence.test.ts`), so the candidates are unchanged.
 */
export const IDENTITY_GROUP_FUNCTION_SHA256 =
  '7fd24d29ac2d6a5aa66182a0df521054c320f9009159764c3fc61ba9dd77bb67';

/**
 * Every account whose identity group may be more than itself, or that a group
 * may answer with: both ends of a redirect, and every identity a link claim or a
 * proof names. A superset of what `external_identity_group_members` connects, so
 * an account outside it is its own whole group and canonicalizing it returns it
 * — which is what lets a broad search skip that work for it. Keep it so when the
 * function learns another kind of link ({@link IDENTITY_GROUP_FUNCTION_SHA256}).
 */
export function identityGroupCandidatesQuery(): SQL {
  const identityOf = (acct: SQL) =>
    sql`join external_identities identity on identity.canonical_acct = ${acct}`;
  return sql`select user_id from canonical_user_redirects
    union select canonical_user_id from canonical_user_redirects
    union select identity.user_id from external_identity_claims claim
      join external_identity_actors actor on actor.actor_uri = claim.actor_uri
      ${identityOf(sql`actor.canonical_acct`)}
      where claim.state = 'linked'
    union select identity.user_id from external_identity_claims claim
      ${identityOf(sql`claim.target_acct`)}
      where claim.state = 'linked'
    union select identity.user_id from external_identity_meta_proofs proof
      ${identityOf(sql`proof.instagram_acct`)}
      where proof.state = 'verified'
    union select identity.user_id from external_identity_meta_proofs proof
      ${identityOf(sql`proof.threads_acct`)}
      where proof.state = 'verified'`;
}

/** Canonicalize an entire candidate set before ranking, OFFSET and LIMIT. */
export function canonicalExternalUserIdsQuery(seedQuery: SQL): SQL {
  return sql`(select distinct user_id from (${canonicalExternalUserMapQuery(seedQuery)}) canonical_users)`;
}

export function canonicalExternalUserMapQuery(seedQuery: SQL): SQL {
  return sql`select members.root_id as source_user_id, coalesce(min(identity.user_id), min(members.user_id)) as user_id
    from ${externalIdentityGroupMembers(sql`array(${seedQuery})`)} members
    left join external_identities identity on identity.user_id = members.user_id
    join users visible_member on visible_member.id = members.user_id
    group by members.root_id
    having bool_and(visible_member.account_status <> 'archived' and visible_member.ethos_tier <> 'restricted' and visible_member.privacy_is_private_account = false)`;
}

export async function getEquivalentUserGroups(
  userIds: string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Record<string, string[]>> {
  if (!userIds.length) return {};
  const seeds = sql`${sql.param([...new Set(userIds)])}::text[]`;
  const rows = await db.execute<{ root_id: string; user_id: string }>(sql`
    with members as (select root_id, user_id from ${externalIdentityGroupMembers(seeds)})
    select root_id, user_id from members
    union select members.root_id, redirect.user_id from canonical_user_redirects redirect
    join members on members.user_id = redirect.canonical_user_id
  `);
  const groups: Record<string, string[]> = Object.create(null);
  for (const row of rows) {
    groups[row.root_id] ??= [];
    groups[row.root_id].push(row.user_id);
  }
  return groups;
}

export async function getEquivalentUserIds(
  userId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<string[]> {
  return (await getEquivalentUserGroups([userId], db))[userId] ?? [userId];
}

export async function expandEquivalentUserIds(
  userIds: string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<string[]> {
  return [...new Set(Object.values(await getEquivalentUserGroups(userIds, db)).flat())];
}

/** The canonical user of `id`'s group, and the group it was chosen from. */
async function resolveCanonicalGroup(
  id: string,
  db: DatabaseOrTransaction,
): Promise<{ canonical: string; group: string[] }> {
  const group = await getEquivalentUserIds(id, db);
  const [identity] = await db
    .select({ userId: externalIdentities.userId })
    .from(externalIdentities)
    .where(inArray(externalIdentities.userId, group))
    .orderBy(externalIdentities.userId)
    .limit(1);
  return { canonical: identity?.userId ?? (await resolvePhysicalUserId(id, db)), group };
}

/**
 * The canonical user of `id`: the lowest-id member of its identity group that
 * has an external identity, or else where its redirects lead.
 *
 * {@link resolveCanonicalGroup}'s answer in ONE statement instead of two: it is
 * read on nearly every user read (profile by handle, by id, the `:userId`
 * routes), and each serial round trip to the database is paid in network
 * latency. The group is the exact union {@link getEquivalentUserGroups} reads
 * and the identity is the same `order by user_id limit 1` over it; when a group
 * came back empty that read fell back to `[id]`, and so does this (the function
 * always returns the seed, so it does not happen). The group is handed to the
 * identity probe as ONE array (`= any(array(...))`), the shape the separate
 * read had: Postgres probes `external_identities_user_id_idx` per member. An
 * `in (select ...)` there plans as a walk of the whole index in `user_id` order
 * filtered by the group, which for an account with no identity is every row. The redirect walk a group
 * with no external identity takes starts in the same statement too: its first
 * step (`canonical_user_redirects` is keyed by `user_id`) is read alongside, so
 * a plain account is one round trip and only a chain walks on.
 */
export async function resolveCanonicalUserId(
  id: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<string> {
  const seeds = sql`${sql.param([id])}::text[]`;
  const [row] = await db.execute<{ user_id: string | null; redirect_to: string | null }>(sql`
    with members as (select root_id, user_id from ${externalIdentityGroupMembers(seeds)}),
    grp as (
      select user_id from members
      union select redirect.user_id from canonical_user_redirects redirect
      join members on members.user_id = redirect.canonical_user_id
    )
    select (
      select identity.user_id from external_identities identity
      where identity.user_id = any(
        coalesce(nullif(array(select user_id from grp), '{}'::text[]), array[${id}::text])
      )
      order by identity.user_id
      limit 1
    ) as user_id, (
      select redirect.canonical_user_id from canonical_user_redirects redirect
      where redirect.user_id = ${id}::text
    ) as redirect_to
  `);
  if (row && row.user_id !== null) return row.user_id;
  return resolvePhysicalUserId(
    id,
    db,
    row ? (row.redirect_to === null ? null : { canonicalUserId: row.redirect_to }) : undefined,
  );
}

export async function getCanonicalUserRedirects(userId: string): Promise<string[]> {
  const db = getDb();
  const { canonical, group } = await resolveCanonicalGroup(userId, db);
  // The group of an id that is already canonical is the one just read.
  const canonicalGroup = canonical === userId ? group : await getEquivalentUserIds(canonical, db);
  return canonicalGroup.filter((id) => id !== canonical);
}

export async function getExternalIdentitiesForUser(userId: string) {
  return getDb()
    .select({
      sourceUserId: externalIdentities.userId,
      canonicalAcct: externalIdentities.canonicalAcct,
      network: externalIdentities.network,
      protocol: externalIdentityActors.protocol,
      actorUri: externalIdentityActors.actorUri,
      transportAcct: externalIdentityActors.transportAcct,
    })
    .from(externalIdentities)
    .innerJoin(
      externalIdentityActors,
      eq(externalIdentityActors.canonicalAcct, externalIdentities.canonicalAcct),
    )
    .where(inArray(externalIdentities.userId, await getEquivalentUserIds(userId)));
}

/** A reciprocal explicit source link is required even when handles happen to match. */
export function linkedSourceAcct(link: string): string | null {
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const host = url.hostname.replace(/^www\./, '');
    const match = url.pathname.match(/^\/@?([a-zA-Z0-9._]+)\/?$/);
    if (!match || !['instagram.com', 'threads.net', 'threads.com'].includes(host)) return null;
    return `${match[1].toLowerCase()}@${host === 'threads.com' ? 'threads.net' : host}`;
  } catch {
    return null;
  }
}

/**
 * Converge `from` into `to`. Returns the ids that now redirect somewhere else:
 * `from` itself, plus every id whose redirect pointed at `from` and now points at
 * `to`. Empty when they are already one account (nothing written).
 */
async function mergeUsers(tx: Transaction, from: string, to: string): Promise<string[]> {
  if (from === to) return [];
  const candidates = await tx
    .select({ type: users.type })
    .from(users)
    .where(or(eq(users.id, from), eq(users.id, to)))
    .for('update');
  if (candidates.length !== 2 || candidates.some((user) => user.type !== 'federated'))
    throw new Error('Only external users may converge');
  // Keep originals for historical references; copy moderation to the canonical account first.
  for (const row of await tx
    .select()
    .from(blocks)
    .where(or(eq(blocks.userId, from), eq(blocks.blockedId, from)))) {
    const { id: _id, ...copy } = row;
    await tx
      .insert(blocks)
      .values({
        ...copy,
        userId: row.userId === from ? to : row.userId,
        blockedId: row.blockedId === from ? to : row.blockedId,
      })
      .onConflictDoNothing();
  }
  for (const row of await tx
    .select()
    .from(restrictions)
    .where(or(eq(restrictions.userId, from), eq(restrictions.restrictedId, from)))) {
    const { id: _id, ...copy } = row;
    await tx
      .insert(restrictions)
      .values({
        ...copy,
        userId: row.userId === from ? to : row.userId,
        restrictedId: row.restrictedId === from ? to : row.restrictedId,
      })
      .onConflictDoNothing();
  }
  for (const row of await tx
    .select()
    .from(userFollows)
    .where(or(eq(userFollows.followerId, from), eq(userFollows.followedId, from)))) {
    const { id: _id, ...copy } = row;
    const followerId = row.followerId === from ? to : row.followerId;
    const followedId = row.followedId === from ? to : row.followedId;
    if (followerId !== followedId)
      await tx
        .insert(userFollows)
        .values({ ...copy, followerId, followedId })
        .onConflictDoNothing();
    await tx.delete(userFollows).where(eq(userFollows.id, row.id));
  }
  const [oldTarget] = await tx
    .select()
    .from(followTargets)
    .where(eq(followTargets.localUserId, from));
  const [newTarget] = await tx
    .select()
    .from(followTargets)
    .where(eq(followTargets.localUserId, to));
  if (oldTarget && !newTarget)
    await tx
      .update(followTargets)
      .set({ localUserId: to })
      .where(eq(followTargets.id, oldTarget.id));
  {
    const affected =
      oldTarget && newTarget
        ? or(
            eq(followRelationships.followTargetId, oldTarget.id),
            eq(followRelationships.followerUserId, from),
          )
        : eq(followRelationships.followerUserId, from);
    for (const edge of await tx.select().from(followRelationships).where(affected)) {
      const followTargetId =
        oldTarget && newTarget && edge.followTargetId === oldTarget.id
          ? newTarget.id
          : edge.followTargetId;
      const followerUserId = edge.followerUserId === from ? to : edge.followerUserId;
      const [existing] = await tx
        .select()
        .from(followRelationships)
        .where(
          and(
            eq(followRelationships.followerUserId, followerUserId),
            eq(followRelationships.followTargetId, followTargetId),
          ),
        );
      if (!existing || existing.id === edge.id) {
        await tx
          .update(followRelationships)
          .set({ followTargetId, followerUserId })
          .where(eq(followRelationships.id, edge.id));
      } else {
        // A rejection beats a request; an established active follow stays active.
        const state = [existing.state, edge.state].includes('active')
          ? 'active'
          : [existing.state, edge.state].includes('rejected')
            ? 'rejected'
            : 'requested';
        await tx
          .update(followRelationships)
          .set({ state })
          .where(eq(followRelationships.id, existing.id));
        for (const override of await tx
          .select()
          .from(followApplicationOverrides)
          .where(eq(followApplicationOverrides.relationshipId, edge.id))) {
          const { id: _id, ...copy } = override;
          await tx
            .insert(followApplicationOverrides)
            .values({ ...copy, relationshipId: existing.id })
            .onConflictDoUpdate({
              target: [
                followApplicationOverrides.relationshipId,
                followApplicationOverrides.applicationId,
              ],
              set: {
                mode: sql`case when ${followApplicationOverrides.mode} = 'disabled' or ${override.mode} = 'disabled' then 'disabled' else 'enabled' end`,
              },
            });
        }
        // Events intentionally have no relationship foreign key: history survives deduplication.
        await tx.delete(followRelationships).where(eq(followRelationships.id, edge.id));
      }
    }
  }
  await tx
    .update(externalIdentities)
    .set({ userId: to })
    .where(eq(externalIdentities.userId, from));
  const repointed = await tx
    .update(canonicalUserRedirects)
    .set({ canonicalUserId: to })
    .where(eq(canonicalUserRedirects.canonicalUserId, from))
    .returning({ userId: canonicalUserRedirects.userId });
  await tx
    .insert(canonicalUserRedirects)
    .values({ userId: from, canonicalUserId: to })
    .onConflictDoNothing();
  return [from, ...repointed.map((row) => row.userId)];
}

/**
 * A remote account MOVED to a LOCAL Oxy account, which
 * `services/federationMove.service.ts` has already proven (the local account's
 * live alias names the old actor, and a fresh fetch of the old actor names the
 * local one as `movedTo`). Runs inside that caller's transaction.
 *
 * Narrower than {@link mergeUsers} on purpose: only blocks and restrictions
 * OTHER users hold against the old account are carried to the target (as
 * Mastodon does — you blocked that person, you keep them blocked), and the
 * redirect is recorded. Follows move separately
 * (`followCommand.moveAccountFollowers`); the old account's OWN blocks, follows
 * and identity rows stay where they are.
 */
export async function applyVerifiedMoveRedirect(
  tx: Transaction,
  input: { fromUserId: string; toUserId: string },
): Promise<void> {
  const { fromUserId: from, toUserId: to } = input;
  const candidates = await tx
    .select({ id: users.id, type: users.type })
    .from(users)
    .where(or(eq(users.id, from), eq(users.id, to)))
    .for('update');
  if (
    candidates.find((user) => user.id === from)?.type !== 'federated' ||
    candidates.find((user) => user.id === to)?.type !== 'local'
  ) {
    throw new Error('A verified Move converges a federated account into a local one');
  }
  const carriedBlocks = await tx
    .select()
    .from(blocks)
    .where(and(eq(blocks.blockedId, from), ne(blocks.userId, to)));
  if (carriedBlocks.length) {
    await tx
      .insert(blocks)
      .values(carriedBlocks.map(({ id: _id, ...row }) => ({ ...row, blockedId: to })))
      .onConflictDoNothing();
  }
  const carriedRestrictions = await tx
    .select()
    .from(restrictions)
    .where(and(eq(restrictions.restrictedId, from), ne(restrictions.userId, to)));
  if (carriedRestrictions.length) {
    await tx
      .insert(restrictions)
      .values(carriedRestrictions.map(({ id: _id, ...row }) => ({ ...row, restrictedId: to })))
      .onConflictDoNothing();
  }
  await tx
    .update(canonicalUserRedirects)
    .set({ canonicalUserId: to })
    .where(eq(canonicalUserRedirects.canonicalUserId, from));
  await tx
    .insert(canonicalUserRedirects)
    .values({ userId: from, canonicalUserId: to })
    .onConflictDoNothing();
}

/** Refuse irreversible transport convergence when historical ownership conflicts. */
function assertCompatibleSource(
  existing: Pick<
    typeof users.$inferSelect,
    'federationActorUri' | 'nameDisplay' | 'nameFirst' | 'nameLast'
  >,
  input: RegisterExternalIdentityInput,
  storedStableId?: string | null,
) {
  if (!existing.federationActorUri)
    throw new ConflictError('Existing external account has no verifiable source binding');
  if (existing.federationActorUri === input.actorUri) return;
  const historicalStableId =
    storedStableId ??
    (existing.federationActorUri.startsWith('did:') ? existing.federationActorUri : undefined);
  if (historicalStableId || input.stableId) {
    if (!historicalStableId || historicalStableId !== input.stableId) {
      throw new ConflictError(
        'External source ownership is not proven to match the existing account',
      );
    }
    return;
  }
  // Recyclable handles retain a documented residual risk. A contradictory
  // nonempty profile is nevertheless a refusal, never a last-writer merge.
  // Names compare by their LETTERS: a row stored before names were cleaned by
  // kind lost its digits, and must not contradict the same title with them.
  const normalizeName = (value: string | null | undefined) =>
    (value ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}]/gu, '');
  const previousName = normalizeName(
    existing.nameDisplay || [existing.nameFirst, existing.nameLast].filter(Boolean).join(' '),
  );
  const incomingName = normalizeName(
    cleanAccountName(input.profile.displayName ?? '', input.profile.kind),
  );
  if (previousName && incomingName && previousName !== incomingName) {
    throw new ConflictError('External source profile contradicts the existing account');
  }
}

/**
 * The `users` columns a registration copies from the source, written alike when
 * the account is created and on every later refresh — one list, so a column
 * cannot be refreshed but never set at birth, or the reverse.
 *
 * The name is cleaned and shaped by `kind` (`untrustedNameColumns`).
 */
function federatedProfileColumns(
  canonicalAcct: string,
  network: string,
  profile: RegisterExternalIdentityInput['profile'],
  kind: AccountKind,
) {
  return {
    username: canonicalAcct,
    federationDomain: network,
    kind,
    ...untrustedNameColumns(profile.displayName, kind),
    bio: profile.bio || null,
    description: profile.bio || null,
    // Refreshed like the bio: a source that stops declaring pronouns clears them.
    pronouns: kind === 'personal' && profile.pronouns ? profile.pronouns : 'unspecified',
    federationLastResolvedAt: new Date(),
    federationUnavailableAt: null,
    federationUnavailableReason: null,
  };
}

export async function registerExternalIdentity(input: RegisterExternalIdentityInput) {
  // Persist bounded source claims only; immutable identity proof has its own field.
  input = {
    ...input,
    evidenceLinks: [
      ...new Set(
        (input.evidenceLinks ?? []).filter(
          (link) =>
            typeof link === 'string' && link.length <= 2048 && linkedSourceAcct(link) !== null,
        ),
      ),
    ].slice(0, 32),
  };
  const canonicalAcct = normalizeExternalAcct(input.canonicalAcct);
  const network = canonicalAcct.slice(canonicalAcct.lastIndexOf('@') + 1);
  if (!canonicalAcct.includes('@') || !input.actorUri || !network)
    throw new Error('Invalid external identity');
  // The common call re-registers an identity that is already settled; that touches
  // only its own rows, so it takes the registry lock SHARED (plus a per-account
  // lock) and runs beside other such refreshes. Anything that can converge
  // identities across networks keeps the exclusive lock, which excludes everything.
  if (await isSettledRefresh(getDb(), input, canonicalAcct, network)) {
    try {
      return await runRegistration(input, canonicalAcct, network, 'shared');
    } catch (error) {
      if (!(error instanceof NotASettledRefresh)) throw error;
    }
  }
  return runRegistration(input, canonicalAcct, network, 'exclusive');
}

class NotASettledRefresh extends Error {}

/**
 * True when registering `input` can only rewrite rows that belong to its own
 * canonical account: the identity and the actor row already exist and agree, the
 * source is not Instagram/Threads (the networks whose claims link identities), it
 * declares no claim on another network and has none recorded, and its stable id,
 * user and legacy actor row are consistent. Then `registerExternalIdentity` below
 * runs none of its convergence branches (`mergeUsers`, rename, claim linking), so it
 * cannot interleave unsafely with a refresh of another account. Re-checked under
 * the lock, because the read that chose the mode is not serialized.
 */
async function isSettledRefresh(
  db: DatabaseOrTransaction,
  input: RegisterExternalIdentityInput,
  canonicalAcct: string,
  network: string,
): Promise<boolean> {
  if (['instagram.com', 'threads.net'].includes(network)) return false;
  if (input.protocol === INSTAGRAM_GRAPH_PROTOCOL) return false;
  const claimed = (input.evidenceLinks ?? [])
    .map(linkedSourceAcct)
    .filter(
      (acct): acct is string => !!acct && acct !== canonicalAcct && acct.split('@')[1] !== network,
    );
  if (claimed.length) return false;
  const [identity] = await db
    .select()
    .from(externalIdentities)
    .where(eq(externalIdentities.canonicalAcct, canonicalAcct));
  if (!identity) return false;
  if (identity.stableId && input.stableId && identity.stableId !== input.stableId) return false;
  const [actor] = await db
    .select({ canonicalAcct: externalIdentityActors.canonicalAcct })
    .from(externalIdentityActors)
    .where(eq(externalIdentityActors.actorUri, input.actorUri));
  if (!actor || actor.canonicalAcct !== canonicalAcct) return false;
  if ((await resolvePhysicalUserId(identity.userId, db)) !== identity.userId) return false;
  const [legacy] = await db
    .select({ id: users.id, type: users.type })
    .from(users)
    .where(eq(users.federationActorUri, input.actorUri));
  if (legacy && (legacy.type !== 'federated' || legacy.id !== identity.userId)) return false;
  const oldClaims = await db
    .select({ targetAcct: externalIdentityClaims.targetAcct })
    .from(externalIdentityClaims)
    .where(eq(externalIdentityClaims.actorUri, input.actorUri))
    .limit(1);
  return oldClaims.length === 0;
}

async function runRegistration(
  input: RegisterExternalIdentityInput,
  canonicalAcct: string,
  network: string,
  mode: 'shared' | 'exclusive',
) {
  return getDb()
    .transaction(async (tx) => {
      if (mode === 'exclusive') {
        // Serializes convergence across networks as well as concurrent bridge discovery.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('external-identity-registry'))`);
      } else {
        // Order is always registry lock, then account lock, so no two paths can
        // wait on each other.
        await tx.execute(
          sql`select pg_advisory_xact_lock_shared(hashtext('external-identity-registry'))`,
        );
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`external-identity-registry:${canonicalAcct}`}, 0))`,
        );
        if (!(await isSettledRefresh(tx, input, canonicalAcct, network)))
          throw new NotASettledRefresh();
      }
      let createdUser = false;
      // Whether a row another app can read changed, compared on what each write
      // returned (see the end of this function and `utils/observedUserWrite`).
      // Every branch this function cannot compare cheaply sets it outright.
      let changed = false;
      // Ids a merge below folded into another account (`mergeUsers`): a consumer
      // holding one of them must learn it now redirects, so the caller publishes
      // them too. Empty unless a merge really wrote.
      const mergedUserIds: string[] = [];
      const merge = async (from: string, to: string) => {
        const moved = await mergeUsers(tx, from, to);
        if (!moved.length) return;
        changed = true;
        mergedUserIds.push(...moved);
      };
      let [identity] = await tx
        .select()
        .from(externalIdentities)
        .where(eq(externalIdentities.canonicalAcct, canonicalAcct));
      // A Graph source is a first-party Meta observation of username -> IG User id.
      // It joins the identity its canonical account names; a pinned identity
      // admits it only when that id is the one its owner pin recorded.
      const graphUserId =
        input.protocol === INSTAGRAM_GRAPH_PROTOCOL
          ? instagramGraphUserIdFromActorUri(input.actorUri)
          : null;
      if (
        input.protocol === INSTAGRAM_GRAPH_PROTOCOL &&
        (!graphUserId || network !== 'instagram.com' || input.stableId)
      ) {
        throw new Error('Invalid Instagram Graph source');
      }
      let graphOwnerPinned = false;
      if (graphUserId && identity?.stableId?.startsWith('instagram:pk:')) {
        const pins = await tx
          .select()
          .from(externalIdentityInstagramPins)
          .where(
            and(
              eq(externalIdentityInstagramPins.canonicalAcct, canonicalAcct),
              eq(externalIdentityInstagramPins.state, 'pinned'),
              eq(externalIdentityInstagramPins.sourceUserId, identity.userId),
            ),
          );
        graphOwnerPinned = pins.some(
          (pin) =>
            identity.stableId === `instagram:pk:${pin.instagramPk}` &&
            pin.instagramGraphId === graphUserId,
        );
        if (!graphOwnerPinned)
          return {
            userId: await resolveCanonicalUserId(identity.userId, tx),
            identity,
            createdUser: false,
            deferredInstagramOwnerRefresh: true,
            changed: false,
            mergedUserIds: [] as string[],
          };
      } else if (network === 'instagram.com' && identity?.stableId?.startsWith('instagram:pk:')) {
        const [pin] = await tx
          .select()
          .from(externalIdentityInstagramPins)
          .where(eq(externalIdentityInstagramPins.actorUri, input.actorUri));
        const proof = input.verifiedInstagramPin;
        const matches =
          pin?.state === 'pinned' &&
          pin.canonicalAcct === canonicalAcct &&
          pin.sourceUserId === identity.userId &&
          identity.stableId === `instagram:pk:${pin.instagramPk}` &&
          proof?.documentHash === pin.documentHash &&
          proof.verifiedAt === pin.verifiedAt.toISOString() &&
          pin.verifiedAt.getTime() > Date.now() - 5 * 60_000 &&
          (!identity.metaProofRevokedAt || pin.verifiedAt > identity.metaProofRevokedAt);
        // Nothing below this boundary may refresh ownership, evidence or metadata
        // until the persisted current owner observation matches in this transaction.
        if (!matches)
          return {
            userId: await resolveCanonicalUserId(identity.userId, tx),
            identity,
            createdUser: false,
            deferredInstagramOwnerRefresh: true,
            changed: false,
            mergedUserIds: [] as string[],
          };
      }
      if (identity?.stableId && input.stableId && identity.stableId !== input.stableId)
        throw new ConflictError(
          'External stable identity changed; explicit ownership reconciliation required',
        );
      const [actor] = await tx
        .select()
        .from(externalIdentityActors)
        .where(eq(externalIdentityActors.actorUri, input.actorUri));
      if (identity && !graphOwnerPinned && (!actor || actor.canonicalAcct !== canonicalAcct)) {
        const [existing] = await tx
          .select({
            federationActorUri: users.federationActorUri,
            nameDisplay: users.nameDisplay,
            nameFirst: users.nameFirst,
            nameLast: users.nameLast,
          })
          .from(users)
          .where(eq(users.id, identity.userId));
        if (existing) assertCompatibleSource(existing, input, identity.stableId);
      }
      let renamedFrom: typeof externalIdentities.$inferSelect | undefined;
      if (actor && actor.canonicalAcct !== canonicalAcct) {
        // Only a migration transport key may be promoted to its source account.
        const [previous] = await tx
          .select()
          .from(externalIdentities)
          .where(eq(externalIdentities.canonicalAcct, actor.canonicalAcct));
        // A stable ID the actor URI itself carries (a numeric Threads actor, a
        // Bridgy Fed DID actor) names the subject that actor row always named,
        // even when the previous identity predates stable-ID persistence: a
        // handle change on the source is a rename, not a new person. That holds
        // across networks too, since a legacy row may have kept the bridge's own
        // transport domain where the source now derives its upstream network.
        const boundToActor =
          !!input.stableId &&
          (input.actorUri === input.stableId || input.actorUri.endsWith(`/${input.stableId}`));
        const sameSubject =
          !!input.stableId &&
          !!previous &&
          ((previous.stableId === input.stableId && previous.network === network) ||
            (previous.stableId === null && boundToActor));
        if (sameSubject) renamedFrom = previous;
        if (!sameSubject && actor.canonicalAcct !== normalizeExternalAcct(input.transportAcct))
          throw new ConflictError('Actor already belongs to another external identity');
      }
      const [legacy] = await tx
        .select({ id: users.id, type: users.type })
        .from(users)
        .where(eq(users.federationActorUri, input.actorUri));
      if (legacy && legacy.type !== 'federated')
        throw new ConflictError('External actor belongs to a non-federated account');
      if (!identity) {
        const [named] = await tx
          .select({
            id: users.id,
            type: users.type,
            federationActorUri: users.federationActorUri,
            nameDisplay: users.nameDisplay,
            nameFirst: users.nameFirst,
            nameLast: users.nameLast,
          })
          .from(users)
          .where(sql`lower(btrim(${users.username})) = ${canonicalAcct}`);
        if (named && named.type !== 'federated')
          throw new ConflictError('External identity conflicts with local user');
        if (named) assertCompatibleSource(named, input);
        const [sameSubject] = input.stableId
          ? await tx
              .select()
              .from(externalIdentities)
              .where(
                and(
                  eq(externalIdentities.stableId, input.stableId),
                  eq(externalIdentities.network, network),
                ),
              )
              .limit(1)
          : [];
        let userId = sameSubject?.userId ?? renamedFrom?.userId ?? named?.id ?? legacy?.id;
        // A new identity row (and, below, possibly a new account).
        changed = true;
        if (!userId) {
          // Born with the whole source profile: the refresh below is skipped for
          // it, so nothing is written to this row twice.
          const user = await insertAccount(tx, {
            ...federatedProfileColumns(
              canonicalAcct,
              network,
              input.profile,
              input.profile.kind ?? 'personal',
            ),
            type: 'federated',
            federationActorUri: input.actorUri,
          });
          userId = user.id;
          createdUser = true;
        }
        [identity] = await tx
          .insert(externalIdentities)
          .values({
            canonicalAcct,
            userId,
            network,
            stableId: input.stableId,
            evidenceLinks: input.evidenceLinks ?? [],
          })
          .returning();
      } else {
        const canonicalId = await resolvePhysicalUserId(identity.userId, tx);
        if (legacy) await merge(await resolvePhysicalUserId(legacy.id, tx), canonicalId);
        const [identityBefore] = await tx
          .select({
            evidenceLinks: externalIdentities.evidenceLinks,
            stableId: externalIdentities.stableId,
          })
          .from(externalIdentities)
          .where(eq(externalIdentities.canonicalAcct, canonicalAcct))
          // The UPDATE's own strength; `FOR UPDATE` would block FK checks (`observedUserWrite`).
          .for('no key update');
        // A Graph source carries no claims of its own; it never clears the bridge's.
        [identity] = await tx
          .update(externalIdentities)
          .set({
            evidenceLinks: graphUserId
              ? identity.evidenceLinks
              : (input.evidenceLinks ?? identity.evidenceLinks),
            stableId: input.stableId ?? identity.stableId,
          })
          .where(eq(externalIdentities.canonicalAcct, canonicalAcct))
          .returning();
        if (
          !sameObservedRow(identityBefore, {
            evidenceLinks: identity?.evidenceLinks,
            stableId: identity?.stableId,
          })
        )
          changed = true;
      }
      if (legacy) await merge(await resolvePhysicalUserId(legacy.id, tx), identity.userId);
      // `avatar` is never set FROM the source here — only `persistFederatedAvatar`
      // writes it, and only with an Oxy Cloud file id. A remote URL standing in for
      // the mirror is what a failed download used to leave behind forever (a signed
      // Meta CDN URL expires and 403s; measured on ibaillanos@instagram.com), so any
      // non-file-id value is cleared on every registration and the mirror is
      // rescheduled against the fresh source picture. A stored file id is kept: it
      // is the previous good mirror. A user created above has no avatar and
      // already carries these columns.
      if (!createdUser) {
        // A source without a kind of its own keeps the one the row already has.
        const kind =
          input.profile.kind ??
          (
            await tx.select({ kind: users.kind }).from(users).where(eq(users.id, identity.userId))
          )[0]?.kind ??
          'personal';
        // Compared on the row this UPDATE returns: an identical source profile
        // moves only the resolve clock and `updated_at`, which no app reads.
        const profileWrite = await updateUserObserved(tx, eq(users.id, identity.userId), {
          ...federatedProfileColumns(canonicalAcct, network, input.profile, kind),
          avatar: avatarKeepingMirror(),
        });
        if (profileWrite.changed) changed = true;
      }
      const actorValues = {
        canonicalAcct,
        transportAcct: normalizeExternalAcct(input.transportAcct),
        protocol: input.protocol,
        evidenceLinks: input.evidenceLinks ?? [],
      };
      const actorColumns = {
        canonicalAcct: externalIdentityActors.canonicalAcct,
        transportAcct: externalIdentityActors.transportAcct,
        protocol: externalIdentityActors.protocol,
        evidenceLinks: externalIdentityActors.evidenceLinks,
      };
      const [actorBefore] = await tx
        .select(actorColumns)
        .from(externalIdentityActors)
        .where(eq(externalIdentityActors.actorUri, input.actorUri))
        .for('no key update');
      const [actorAfter] = await tx
        .insert(externalIdentityActors)
        .values({ actorUri: input.actorUri, ...actorValues })
        .onConflictDoUpdate({ target: externalIdentityActors.actorUri, set: actorValues })
        .returning(actorColumns);
      if (!sameObservedRow(actorBefore, actorAfter)) changed = true;
      if (actor && actor.canonicalAcct !== canonicalAcct) {
        // The actor moved to this identity (a rename): the old one may go.
        changed = true;
        const remaining = await tx
          .select()
          .from(externalIdentityActors)
          .where(eq(externalIdentityActors.canonicalAcct, actor.canonicalAcct));
        if (!remaining.length)
          await tx
            .delete(externalIdentities)
            .where(eq(externalIdentities.canonicalAcct, actor.canonicalAcct));
      }
      const claimed = (input.evidenceLinks ?? [])
        .map(linkedSourceAcct)
        .filter(
          (acct): acct is string =>
            !!acct && acct !== canonicalAcct && acct.split('@')[1] !== network,
        );
      const oldClaims = await tx
        .select()
        .from(externalIdentityClaims)
        .where(eq(externalIdentityClaims.actorUri, input.actorUri));
      for (const claim of oldClaims) {
        if (!claimed.includes(claim.targetAcct)) {
          changed = true;
          await tx
            .update(externalIdentityClaims)
            .set({ state: 'revoked' })
            .where(
              and(
                eq(externalIdentityClaims.actorUri, input.actorUri),
                eq(externalIdentityClaims.targetAcct, claim.targetAcct),
              ),
            );
          // The reverse claim is pending once reciprocity disappears.
          await tx.execute(sql`update external_identity_claims set state = 'pending', updated_at = now()
          where target_acct = ${canonicalAcct} and state = 'linked' and actor_uri in
          (select actor_uri from external_identity_actors where canonical_acct = ${claim.targetAcct})`);
        }
      }
      if (['instagram.com', 'threads.net'].includes(network)) {
        for (const linked of claimed) {
          // Claim state decides which accounts are one person; not compared.
          changed = true;
          const [targetIdentity] = await tx
            .select()
            .from(externalIdentities)
            .where(eq(externalIdentities.canonicalAcct, linked));
          const reverse = await tx
            .select({
              actorUri: externalIdentityClaims.actorUri,
              sourceStableId: externalIdentityClaims.sourceStableId,
            })
            .from(externalIdentityClaims)
            .innerJoin(
              externalIdentityActors,
              eq(externalIdentityActors.actorUri, externalIdentityClaims.actorUri),
            )
            .where(
              and(
                eq(externalIdentityActors.canonicalAcct, linked),
                eq(externalIdentityClaims.targetAcct, canonicalAcct),
                sql`${externalIdentityClaims.state} <> 'revoked'`,
                sql`${externalIdentityActors.updatedAt} > now() - interval '7 days'`,
              ),
            );
          const state =
            input.stableId &&
            targetIdentity?.stableId &&
            reverse.some((claim) => claim.sourceStableId === targetIdentity.stableId)
              ? 'linked'
              : 'pending';
          const pins = {
            sourceStableId: input.stableId ?? null,
            targetStableId: targetIdentity?.stableId ?? null,
          };
          await tx
            .insert(externalIdentityClaims)
            .values({ actorUri: input.actorUri, targetAcct: linked, state, ...pins })
            .onConflictDoUpdate({
              target: [externalIdentityClaims.actorUri, externalIdentityClaims.targetAcct],
              set: { state, ...pins },
            });
          for (const claim of reverse)
            await tx
              .update(externalIdentityClaims)
              .set({
                state: claim.sourceStableId === targetIdentity?.stableId ? state : 'pending',
                targetStableId: input.stableId ?? null,
              })
              .where(
                and(
                  eq(externalIdentityClaims.actorUri, claim.actorUri),
                  eq(externalIdentityClaims.targetAcct, canonicalAcct),
                ),
              );
        }
      }
      return {
        userId: await resolveCanonicalUserId(identity.userId, tx),
        identity,
        createdUser,
        deferredInstagramOwnerRefresh: false,
        changed: changed || createdUser,
        mergedUserIds: [...new Set(mergedUserIds)],
      };
    })
    .catch(async (error: unknown) => {
      if (error instanceof Error && error.message.startsWith('External stable identity changed')) {
        await revokeMetaIdentityProof(canonicalAcct, 'stable_identity_changed');
        // A contradictory source owner must immediately invalidate earlier equivalence.
        await getDb().execute(sql`update external_identity_claims set state = 'revoked', updated_at = now()
        where target_acct = ${canonicalAcct} or actor_uri in
        (select actor_uri from external_identity_actors where canonical_acct = ${canonicalAcct})`);
      }
      throw error;
    });
}

/** One group query and one actor query regardless of a profile page's size. */
export async function resolveExternalIdentityUsers(userIds: string[]) {
  return resolveExternalIdentityUsersInGroups(userIds, await getEquivalentUserGroups(userIds));
}

/**
 * Every account of these groups: what {@link resolveExternalIdentityUsersInGroups}
 * reads identities for, and the superset of the canonical ids it resolves to
 * (each seed's group contains the seed, and the canonical is a member).
 */
export function equivalentGroupMembers(groups: Record<string, string[]>): string[] {
  return [...new Set(Object.values(groups).flat())];
}

/**
 * {@link resolveExternalIdentityUsers} for groups the caller already read with
 * {@link getEquivalentUserGroups}, so it can issue its own read of the same
 * members alongside this one rather than after it.
 */
export async function resolveExternalIdentityUsersInGroups(
  userIds: string[],
  groups: Record<string, string[]>,
) {
  const members = equivalentGroupMembers(groups);
  const result = new Map<
    string,
    {
      userId: string;
      externalIdentities: Awaited<ReturnType<typeof getExternalIdentitiesForUser>>;
      redirectedUserIds: string[];
    }
  >();
  if (!members.length) return result;
  const identities = await getDb()
    .select({
      sourceUserId: externalIdentities.userId,
      canonicalAcct: externalIdentities.canonicalAcct,
      network: externalIdentities.network,
      protocol: externalIdentityActors.protocol,
      actorUri: externalIdentityActors.actorUri,
      transportAcct: externalIdentityActors.transportAcct,
    })
    .from(externalIdentities)
    .innerJoin(
      externalIdentityActors,
      eq(externalIdentityActors.canonicalAcct, externalIdentities.canonicalAcct),
    )
    .where(inArray(externalIdentities.userId, members));
  for (const requested of userIds) {
    const ids = groups[requested] ?? [requested];
    const matched = identities.filter((identity) => ids.includes(identity.sourceUserId));
    const userId = matched.map((identity) => identity.sourceUserId).sort()[0] ?? requested;
    result.set(requested, {
      userId,
      externalIdentities: matched,
      redirectedUserIds: ids.filter((id) => id !== userId),
    });
  }
  return result;
}
