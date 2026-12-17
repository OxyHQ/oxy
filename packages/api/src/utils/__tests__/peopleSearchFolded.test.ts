/**
 * People search over the folded documents — against a REAL Postgres.
 *
 * A name is found however it is typed, the term cannot widen the pattern, the
 * ranking folds as the match does, and each shape reaches an index. The
 * documents are the triggers' work, so every case just inserts a row.
 */

import { randomUUID } from 'node:crypto';
import { and, eq, inArray, type SQL, sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { insertAccountFixture } from '../../db/__fixtures__/accountIdentity';
import { canonicalUserRedirects, externalIdentityClaims } from '../../db/schema/externalIdentities';
import { organizationProfiles } from '../../db/schema/organizationProfiles';
import { peopleSearchDocuments } from '../../db/schema/peopleSearch';
import { userLocations } from '../../db/schema/userLocations';
import { users } from '../../db/schema/users';
import {
  canonicalExternalUserIdsQuery,
  IDENTITY_GROUP_FUNCTION_SHA256,
  identityGroupCandidatesQuery,
  registerExternalIdentity,
} from '../../services/externalIdentityRegistry.service';
import { recordMetaIdentityProof } from '../../services/federation/metaIdentityProofRegistry.service';
import {
  type FoldedPeopleSearch,
  foldedPeopleSearchMatch,
  foldedPeopleSearchPage,
  foldedPeopleSearchRanking,
  foldedTermLength,
} from '../foldedPeopleSearch';
import {
  PEOPLE_SEARCH_TIERS,
  type PeopleSearchFilters,
  peopleSearchFilterPredicate,
  peopleSearchMatch,
  peopleSearchOrder,
  peopleSearchPredicate,
} from '../profileQuery';

const uniqueId = () => randomUUID().replace(/-/g, '');

async function makeUser(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const id = uniqueId();
  await insertAccountFixture({ id, username: `u${id}`, ...fields });
  return id;
}

type MatchOptions = Parameters<typeof foldedPeopleSearchMatch>[1];

const folded = (term: string, options: MatchOptions = {}): SQL =>
  foldedPeopleSearchMatch(term, options);

/** Ids whose document the term matches, among those the test wrote. */
async function found(term: string, scope: string[], options: MatchOptions = {}): Promise<string[]> {
  const rows = await getDb()
    .select({ id: peopleSearchDocuments.userId })
    .from(peopleSearchDocuments)
    .where(and(inArray(peopleSearchDocuments.userId, scope), folded(term, options)));
  return rows.map((row) => row.id).sort();
}

/** A folded search as a route reads it: the page's accounts, in the page's order. */
async function searched(search: Omit<FoldedPeopleSearch, 'limit'> & { limit?: number }) {
  const found = foldedPeopleSearchPage({ limit: 100, ...search });
  return getDb()
    .select({
      id: users.id,
      tier: sql<number>`people_search_page.tier`.mapWith(Number),
      ...(search.canonical ? { total: found.total } : {}),
    })
    .from(found.page)
    .innerJoin(users, found.account)
    .orderBy(...found.order);
}

/** `GET /profiles/search`'s previous query, as the route writes it. */
async function previousCanonical(term: string, filters: PeopleSearchFilters = {}) {
  return getDb()
    .select({ id: users.id, total: sql<number>`count(*) over ()::int` })
    .from(users)
    .where(
      and(
        peopleSearchPredicate(),
        peopleSearchFilterPredicate(filters),
        inArray(
          users.id,
          canonicalExternalUserIdsQuery(
            sql`select ${users.id} from ${users} where ${and(peopleSearchPredicate(), peopleSearchMatch(term))}`,
          ),
        ),
      ),
    )
    .orderBy(...peopleSearchOrder(term));
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

describe('however the text is typed', () => {
  it.each([
    ['facu diaz', 'Facu D\u00edaz'],
    ['facu d\u00edaz', 'Facu Diaz'],
    ['FACU D\u00cdAZ', 'Facu Diaz'],
    ['Di\u0301az', 'D\u00edaz'],
    ['nino', 'Ni\u00f1o'],
    ['judit', '\uff2a\uff55\uff44\uff49\uff54'],
    ['\uff4a\uff55\uff44\uff49\uff54', 'Judit'],
    ['judit', '\u{1d409}\u{1d42e}\u{1d41d}\u{1d422}\u{1d42d}'],
    ['lukasz', '\u0141ukasz'],
    ['facu diaz', 'Facu\u00a0D\u00edaz'],
  ])('finds %s in %s', async (term, stored) => {
    const id = await makeUser({ nameDisplay: stored });

    expect(await found(term, [id])).toEqual([id]);
  });

  it.each(['username', 'nameFirst', 'nameLast', 'nameDisplay', 'description'] as const)(
    'searches %s',
    async (column) => {
      const marker = uniqueId().slice(0, 10);
      // A username is lowercase (`users_username_lowercase_check`); the other columns keep their capital.
      const id = await makeUser({
        [column]: `${column === 'username' ? 'm' : 'M'}u\u00f1oz${marker}`,
      });

      expect(await found(`munoz${marker}`, [id])).toEqual([id]);
    },
  );

  it('matches within one field, never across two', async () => {
    const marker = uniqueId().slice(0, 10);
    const split = await makeUser({ nameFirst: `Facu${marker}`, nameLast: 'D\u00edaz' });
    const together = await makeUser({ nameDisplay: `Facu${marker} D\u00edaz` });
    const scope = [split, together];

    expect(await found(`facu${marker} diaz`, scope)).toEqual([together]);
    expect(await found(`facu${marker}\ndiaz`, scope)).toEqual([together]);
  });

  it('leaves the description out when asked to', async () => {
    const marker = uniqueId().slice(0, 10);
    const named = await makeUser({ nameFirst: `Jos\u00e9${marker}` });
    const described = await makeUser({ description: `jos\u00e9${marker}` });

    expect(await found(`jose${marker}`, [named, described], { includeDescription: false })).toEqual(
      [named],
    );
  });

  it('searches saved places under includeLocations, each account once', async () => {
    const marker = uniqueId().slice(0, 10);
    const both = await makeUser({ nameDisplay: `San Jos\u00e9 ${marker}` });
    const located = await makeUser();
    const elsewhere = await makeUser();
    const scope = [both, located, elsewhere];
    await getDb()
      .insert(userLocations)
      .values([
        { userId: both, locationKey: 'home', name: 'Home', city: `San Jose ${marker}` },
        { userId: located, locationKey: 'home', name: 'Home', city: `San Jos\u00e9 ${marker}` },
        { userId: elsewhere, locationKey: 'home', name: 'Home', city: 'Nowhere' },
      ]);

    expect(await found(`san jose ${marker}`, scope)).toEqual([both]);
    expect(await found(`san jose ${marker}`, scope, { includeLocations: true })).toEqual(
      [both, located].sort(),
    );
  });

  it('still answers a pasted profile URL and a Bluesky handle exactly', async () => {
    const marker = `r${uniqueId().slice(0, 12)}`;
    const bridged = await makeUser({ username: `${marker}@x.com`, type: 'federated' });
    const bluesky = await makeUser({ username: `${marker}@bsky.social`, type: 'federated' });
    const scope = [bridged, bluesky];

    expect(await found(`https://x.com/${marker}`, scope)).toEqual([bridged]);
    expect(await found(`${marker}.bsky.social`, scope)).toEqual([bluesky]);
  });
});

describe('short terms', () => {
  it.each([
    ['di', 'D\u00edaz'],
    ['\u00e9', 'Eva'],
    ['e', '\u00c9va'],
    ['\uff4a\uff55', 'Judit'],
  ])('prefix-matches %s against %s', async (term, stored) => {
    for (const column of ['nameFirst', 'nameLast', 'nameDisplay'] as const) {
      const id = await makeUser({ [column]: stored });

      expect(await found(term, [id])).toEqual([id]);
    }
  });

  it('stays anchored, and is chosen by the folded length', async () => {
    const starts = await makeUser({ nameFirst: 'Eamon' });
    const contains = await makeUser({ nameFirst: 'Bea' });

    // Three characters as typed, two once folded.
    expect(await found('e\u0301a', [starts, contains])).toEqual([starts]);
  });

  it('reads a term as long as the database folds it', async () => {
    for (const term of [
      'a',
      'D\u00edaz',
      'e\u0301a',
      '\ufdfa',
      '\u00a8',
      '\u0301',
      ' a\nb ',
      '\uff05',
    ]) {
      const [row] = await getDb().execute<{ length: number }>(
        sql`select char_length(btrim(people_search_fold_v1(${term}::text)))::int as length`,
      );

      expect([term, foldedTermLength(term)]).toEqual([term, row.length]);
    }
  });
});

describe('short terms with a character LIKE must escape', () => {
  it.each(['a_', '%a', 'a\\', '__', '%%', 'e\u0301_'])(
    'searches %j inside names and bios, as the previous query does',
    async (term) => {
      const typed = term.normalize('NFC').replace('\u00e9', 'e');
      const m = uniqueId().slice(0, 12);
      // Mid-word, so only a substring search reaches them.
      const named = await makeUser({ nameDisplay: `${m}x${typed}y` });
      const described = await makeUser({ description: `${m} x${typed}y` });
      const other = await makeUser({ nameDisplay: `${m}xaby` });
      const scope = [named, described, other];

      const previous = await getDb()
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, scope), peopleSearchMatch(typed)));

      expect(previous.map((row) => row.id).sort()).toEqual([named, described].sort());
      expect(await found(term, scope)).toEqual([named, described].sort());
    },
  );

  it.each(['_', '%', '\\', 'ab', '\uff05a'])('keeps %j to a prefix', async (term) => {
    const text = getDb().dialect.sqlToQuery(folded(term)).sql;

    expect(text).toContain('"people_search_documents"."username" like');
    expect(text).not.toContain('"search_text"');
  });
});

describe('a term cannot widen the pattern', () => {
  it('matches fullwidth wildcards literally', async () => {
    const marker = uniqueId().slice(0, 8);
    const literal = await makeUser({ nameFirst: `a%_${marker}` });
    const decoy = await makeUser({ nameFirst: `axyb${marker}` });
    const scope = [literal, decoy];

    expect(await found(`a\uff05\uff3f${marker}`, scope)).toEqual([literal]);
    expect(await found(`a\ufe6a\ufe4d${marker}`, scope)).toEqual([literal]);
    expect(await found(`a\uff3c\uff05\uff3f${marker}`, scope)).toEqual([]);
    expect(await found(`${marker}\uff3c`, scope)).toEqual([]);
  });

  it.each([
    '\uff05',
    '\uff3f\uff3f',
    '\uff05\uff05\uff05',
    '%\uff05%',
    '\u0301',
    '\u0301\u0301\u0301',
    '\u00a8',
  ])('does not let %j match an ordinary account', async (term) => {
    const id = await makeUser({ nameFirst: 'Judit', nameLast: 'de Marin', description: 'a b' });
    await getDb().insert(userLocations).values({ userId: id, locationKey: 'home', name: 'Home' });

    expect(await found(term, [id], { includeLocations: true })).toEqual([]);
  });
});

describe('ranking folds as the match does', () => {
  it('assigns each tier to a name typed without its accent', async () => {
    const m = `r${uniqueId().slice(0, 12)}`;
    const name = `D\u00edaz${m}`;
    const plain = { nameFirst: null, nameLast: null, description: null } as const;
    const T = PEOPLE_SEARCH_TIERS;
    const cases: Array<[Partial<typeof users.$inferInsert>, number]> = [
      [{ ...plain, username: `diaz${m}` }, T.exactHandle],
      [{ ...plain, username: `diaz${m}@host.example`, type: 'federated' }, T.exactHandle],
      [{ ...plain, username: `diaz${m}more` }, T.usernamePrefix],
      [{ ...plain, nameDisplay: name }, T.nameExact],
      [{ ...plain, nameFirst: name }, T.nameExact],
      [{ ...plain, nameDisplay: `${name}son` }, T.namePrefix],
      [{ ...plain, nameDisplay: `Notas de ${name}` }, T.namePrefix],
      [{ ...plain, nameDisplay: `zz${name}zz` }, T.substring],
      [{ ...plain, description: `about ${name}` }, T.other],
    ];
    const expected: Record<string, number> = {};
    for (const [fields, tier] of cases) expected[await makeUser(fields)] = tier;

    const rows = await searched({ term: `diaz${m}` });

    expect(Object.fromEntries(rows.map((row) => [row.id, row.tier]))).toEqual(expected);
    expect(rows.map((row) => row.tier)).toEqual([...rows.map((row) => row.tier)].sort());
  });

  it('matches a composed first and last name exactly', async () => {
    const m = `r${uniqueId().slice(0, 12)}`;
    // A name split over two fields is not matched as one: the bio does that.
    const id = await makeUser({
      nameFirst: 'Facu',
      nameLast: `D\u00edaz${m}`,
      description: `facu diaz${m}`,
    });

    expect(await searched({ term: `facu diaz${m}` })).toEqual([
      { id, tier: PEOPLE_SEARCH_TIERS.nameExact },
    ]);
  });

  it('treats folded wildcards as literal characters', async () => {
    const m = `r${uniqueId().slice(0, 12)}`;
    const id = await makeUser({ username: `${m}abc`, description: `${m}% ${m}_bc` });

    for (const term of [`${m}\uff05`, `${m}\uff3fbc`]) {
      expect(await searched({ term })).toEqual([{ id, tier: PEOPLE_SEARCH_TIERS.other }]);
    }
  });
});

describe("one table answers, with the previous query's results", () => {
  it('names no column of `users` in the page it ranks', () => {
    for (const canonical of [false, true]) {
      const ranking = foldedPeopleSearchRanking({
        term: 'facu diaz',
        includeLocations: true,
        canonical,
        filters: { type: 'local', kind: 'personal' },
        limit: 10,
      });
      const text = getDb().dialect.sqlToQuery(ranking).sql;

      expect(text).toContain('"people_search_documents"');
      // The canonicalization joins `users` itself, for the linked accounts alone.
      expect(text.replace(/join users visible_member[\s\S]*?group by/, '')).not.toMatch(
        /"users"\./,
      );
    }
  });

  it('orders and pages exactly as the previous query does', async () => {
    const m = `r${uniqueId().slice(0, 12)}`;
    const rows: Array<Partial<typeof users.$inferInsert>> = [
      { username: m },
      { username: `${m}@host.example`, type: 'federated' },
      { username: `${m}zz`, ethosRankWeight: 1 },
      { username: `${m}yyyy`, ethosRankWeight: 5 },
      { username: `${m}x`, ethosRankWeight: 5 },
      { username: `${m}w@host.example`, type: 'federated', ethosRankWeight: 9 },
      { username: null, nameFirst: m },
      { nameFirst: m },
      { nameDisplay: `Notes of ${m}` },
      { nameDisplay: `x${m}x`, type: 'federated' },
      { description: `about ${m}` },
      { description: `also about ${m}` },
    ];
    for (const fields of rows) await makeUser(fields);

    const previous = (await previousCanonical(m)).map((row) => row.id);
    expect(previous).toHaveLength(rows.length);

    for (const canonical of [false, true]) {
      expect((await searched({ term: m, canonical })).map((row) => row.id)).toEqual(previous);
      const paged: string[] = [];
      // Three a page, so a page boundary falls inside a tier, where the rows of
      // one differ by ethos: the documents must choose each page as
      // `users` would, not only order it.
      for (let offset = 0; offset < rows.length; offset += 3) {
        const page = await searched({ term: m, canonical, offset, limit: 3 });
        if (canonical) expect(page[0].total).toBe(rows.length);
        paged.push(...page.map((row) => row.id));
      }
      expect(paged).toEqual(previous);
    }
  });

  it.each<PeopleSearchFilters>([
    { type: 'local' },
    { type: 'federated' },
    { kind: 'bot' },
    { type: 'local', kind: 'personal' },
  ])('filters %j as the previous query does', async (filters) => {
    const m = `r${uniqueId().slice(0, 12)}`;
    await makeUser({ nameFirst: m });
    await makeUser({ nameFirst: m, type: 'federated' });
    await makeUser({ nameFirst: m, kind: 'bot' });

    const previous = await previousCanonical(m, filters);
    const rows = await searched({ term: m, canonical: true, filters });

    expect(previous.length).toBeGreaterThan(0);
    expect(rows.map(({ id, total }) => ({ id, total }))).toEqual(previous);
  });

  it('never lists an account its document wrongly calls listed', async () => {
    const m = `r${uniqueId().slice(0, 12)}`;
    const hidden = await makeUser({ nameFirst: m, privacyIsPrivateAccount: true });
    await getDb()
      .update(peopleSearchDocuments)
      .set({ listable: true })
      .where(eq(peopleSearchDocuments.userId, hidden));

    for (const canonical of [false, true]) {
      expect(await searched({ term: m, canonical })).toEqual([]);
    }
  });
});

describe('the canonical search answers the same accounts', () => {
  /** What `GET /profiles/search` pages over, among the accounts the test wrote. */
  async function canonical(term: string, scope: string[], isFolded: boolean): Promise<string[]> {
    const rows = isFolded
      ? await searched({ term, canonical: true })
      : await previousCanonical(term);
    return rows
      .map((row) => row.id)
      .filter((id) => scope.includes(id))
      .sort();
  }

  it('lists and counts them once, whatever their identities link', async () => {
    const m = `r${uniqueId().slice(0, 12)}`;
    const target = await makeUser({ nameFirst: m });
    const redirected = await makeUser({ nameFirst: m });
    const alone = await makeUser({ nameFirst: m });
    await getDb()
      .insert(canonicalUserRedirects)
      .values({ userId: redirected, canonicalUserId: target });

    const previous = await previousCanonical(m);
    const rows = await searched({ term: m, canonical: true });

    expect(previous.map((row) => row.id).sort()).toEqual([target, alone].sort());
    expect(rows.map(({ id, total }) => ({ id, total }))).toEqual(previous);
  });

  it('knows the links the identity graph follows today', async () => {
    const [row] = await getDb().execute<{ digest: string }>(sql`
      select encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') as digest
      from pg_proc where proname = 'external_identity_group_members'`);

    // A different digest: `external_identity_group_members` changed. See
    // IDENTITY_GROUP_FUNCTION_SHA256 before updating it.
    expect(row.digest).toBe(IDENTITY_GROUP_FUNCTION_SHA256);
  });

  it('reaches a linked account through the other name, and knows every linked account', async () => {
    const handle = uniqueId();
    // Letters only: a person's name is stripped of digits.
    const letters = uniqueId().replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
    const hidden = `Hidden r${letters.slice(0, 20)}`;
    const side = (host: string, name: string) => ({
      canonicalAcct: `${name}${handle}@${host}`,
      actorUri: `https://${host}/users/${name}${handle}`,
      transportAcct: `${name}${handle}@${host}`,
      stableId: `https://${host}/users/${name}${handle}`,
      protocol: 'activitypub',
    });
    const first = side('one.example', 'a');
    const second = side('two.example', 'b');
    const firstId = (await registerExternalIdentity({ ...first, profile: { displayName: 'One' } }))
      .identity.userId;
    const secondId = (
      await registerExternalIdentity({ ...second, profile: { displayName: hidden } })
    ).identity.userId;
    await getDb()
      .insert(externalIdentityClaims)
      .values(
        [
          [first, second],
          [second, first],
        ].map(([from, to]) => ({
          actorUri: from.actorUri,
          targetAcct: to.canonicalAcct,
          sourceStableId: from.stableId,
          targetStableId: to.stableId,
          state: 'linked' as const,
        })),
      );
    const scope = [firstId, secondId];

    const previous = await canonical(hidden, scope, false);

    expect(previous).toHaveLength(1);
    expect(await canonical(hidden, scope, true)).toEqual(previous);
    // Everyone the identity graph connects to somebody is a candidate: the
    // search skips the graph for every other account.
    const [outside] = await getDb().execute<{ linked: number }>(sql`
      select count(*)::int as linked
      from external_identity_group_members(array(
        select id from users where id not in (${identityGroupCandidatesQuery()})
      )) members
      where members.root_id <> members.user_id`);
    expect(outside.linked).toBe(0);
    const candidates = await getDb().execute<{ user_id: string }>(identityGroupCandidatesQuery());
    expect(candidates.map((row) => row.user_id)).toEqual(expect.arrayContaining(scope));
  });

  it('refuses what the previous query refused to start from', async () => {
    const m = `r${uniqueId().slice(0, 12)}`;
    const plain = await makeUser({ nameFirst: m });
    const archived = await makeUser({ nameFirst: m, accountStatus: 'archived' });
    const restricted = await makeUser({ nameFirst: m, ethosTier: 'restricted' });
    const hidden = await makeUser({ nameFirst: m, privacyIsPrivateAccount: true });
    const suppressed = await makeUser({ nameFirst: m, kind: 'organization' });
    await getDb()
      .update(organizationProfiles)
      .set({ status: 'suppressed' })
      .where(eq(organizationProfiles.accountId, suppressed));
    // Accounts redirected to another: a hidden one must not surface its target,
    // which the canonicalization would not notice, not being in its group.
    const behindHidden = await makeUser();
    const behindVisible = await makeUser();
    const redirectedHidden = await makeUser({ nameFirst: m, accountStatus: 'archived' });
    const redirectedVisible = await makeUser({ nameFirst: m });
    await getDb()
      .insert(canonicalUserRedirects)
      .values([
        { userId: redirectedHidden, canonicalUserId: behindHidden },
        { userId: redirectedVisible, canonicalUserId: behindVisible },
      ]);
    const scope = [
      plain,
      archived,
      restricted,
      hidden,
      suppressed,
      behindHidden,
      behindVisible,
      redirectedHidden,
      redirectedVisible,
    ];

    const previous = await canonical(m, scope, false);

    expect(previous).toEqual([plain, behindVisible].sort());
    expect(await canonical(m, scope, true)).toEqual(previous);
  });

  it('does not reach a linked account through a suppressed organization', async () => {
    // Letters only: a person's name is stripped of digits.
    const letters = uniqueId().replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
    const hidden = `Hidden r${letters.slice(0, 20)}`;
    const handle = uniqueId();
    const threadsActor = `https://threads.net/ap/users/${Date.now()}`;
    const instagram = {
      canonicalAcct: `${handle}@instagram.com`,
      actorUri: `https://kilogram.makeup/users/${handle}`,
      transportAcct: `${handle}@kilogram.makeup`,
      protocol: 'activitypub',
      profile: { displayName: 'Visible' },
    };
    const threads = {
      canonicalAcct: `thread${handle}@threads.net`,
      actorUri: threadsActor,
      transportAcct: `thread${handle}@threads.net`,
      stableId: threadsActor,
      protocol: 'activitypub',
      profile: { displayName: hidden },
    };
    // The older account is the group's canonical one; the organization is the other.
    const person = await registerExternalIdentity(instagram);
    const organization = await registerExternalIdentity(threads);
    await recordMetaIdentityProof(
      {
        instagramActorUri: instagram.actorUri,
        threadsActorUri: threads.actorUri,
        instagramAcct: instagram.canonicalAcct,
        threadsAcct: threads.canonicalAcct,
        instagramPk: String(Date.now()),
        instagramGraphId: '17841401746480004',
        threadsWebPk: '63055343223',
        instagramProfileUrl: `https://www.instagram.com/${handle}/`,
        threadsProfileUrl: `https://www.threads.com/@thread${handle}`,
        policyVersion: 'meta-profile-badges-2026-09-13-v1',
        instagramDocumentHash: 'b'.repeat(64),
        threadsDocumentHash: 'c'.repeat(64),
        evidenceDigest: 'a'.repeat(64),
        verifiedAt: new Date(),
      },
      { createdInstagramUserId: person.identity.userId },
    );
    const personId = person.identity.userId;
    const organizationId = organization.identity.userId;
    expect(organizationId).not.toBe(personId);
    await getDb().transaction(async (tx) => {
      await tx.update(users).set({ kind: 'organization' }).where(eq(users.id, organizationId));
      await tx
        .insert(organizationProfiles)
        .values({ accountId: organizationId, claimStatus: 'claimed' });
    });
    const scope = [personId, organizationId];

    // A name only the organization has finds the linked account while the
    // organization is listed...
    expect(await canonical(hidden, scope, false)).toEqual([personId]);
    expect(await canonical(hidden, scope, true)).toEqual([personId]);

    await getDb()
      .update(organizationProfiles)
      .set({ status: 'suppressed' })
      .where(eq(organizationProfiles.accountId, organizationId));

    // ...and nobody once it is not.
    expect(await canonical(hidden, scope, false)).toEqual([]);
    expect(await canonical(hidden, scope, true)).toEqual([]);
  });
});

describe('every shape reaches an index', () => {
  /** The plan with sequential and plain index scans off: only bitmaps remain. */
  async function plan(predicate: SQL): Promise<string> {
    return getDb().transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      await tx.execute(sql`set local enable_indexscan = off`);
      const rows = await tx.execute<{ 'QUERY PLAN': string }>(
        sql`explain (costs off) select user_id from people_search_documents where ${predicate}`,
      );
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    });
  }

  it.each(['alice', 'd\u00edaz', 'facu d\u00edaz', 'a%_b'])(
    'uses the trigram index for %s',
    async (term) => {
      const text = await plan(folded(term));

      expect(text).toContain('people_search_documents_search_text_trgm_idx');
      expect(text).not.toContain('Seq Scan on people_search_documents');
    },
  );

  it.each(['ab', '\u00e9'])('uses every prefix index for %s', async (term) => {
    const text = await plan(folded(term));

    for (const column of ['username', 'name_first', 'name_last', 'name_display']) {
      expect(text).toContain(`people_search_documents_${column}_prefix_idx`);
    }
  });

  it('uses both trigram indexes when places are searched', async () => {
    const text = await plan(folded('m\u00e1laga', { includeLocations: true }));

    expect(text).toContain('people_search_documents_search_text_trgm_idx');
    expect(text).toContain('people_search_places_search_text_trgm_idx');
  });
});
