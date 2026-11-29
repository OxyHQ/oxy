/**
 * People search over the folded documents — against a REAL Postgres.
 *
 * A name is found however it is typed, the term cannot widen the pattern, the
 * ranking folds as the match does, and each shape reaches an index. The
 * documents are the triggers' work, so every case just inserts a row.
 */

import { randomUUID } from 'node:crypto';
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { insertAccountFixture } from '../../db/__fixtures__/accountIdentity';
import { canonicalUserRedirects } from '../../db/schema/externalIdentities';
import { organizationProfiles } from '../../db/schema/organizationProfiles';
import { userLocations } from '../../db/schema/userLocations';
import { users } from '../../db/schema/users';
import {
  canonicalExternalUserIdsQuery,
  registerExternalIdentity,
} from '../../services/externalIdentityRegistry.service';
import { recordMetaIdentityProof } from '../../services/federation/metaIdentityProofRegistry.service';
import {
  foldedTermLength,
  joinPeopleSearchDocuments,
  PEOPLE_SEARCH_TIERS,
  peopleSearchMatch,
  peopleSearchOrder,
  type PeopleSearchMatchOptions,
  peopleSearchPredicate,
  peopleSearchRelevance,
  peopleSearchSeed,
} from '../profileQuery';

const uniqueId = () => randomUUID().replace(/-/g, '');

async function makeUser(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const id = uniqueId();
  await insertAccountFixture({ id, username: `u${id}`, ...fields });
  return id;
}

const folded = (term: string, options: PeopleSearchMatchOptions = {}): SQL =>
  peopleSearchMatch(term, { ...options, folded: true });

/** Ids the folded query admits, among those the test wrote. */
async function found(
  term: string,
  scope: string[],
  options: PeopleSearchMatchOptions = {},
): Promise<string[]> {
  const rows = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, scope), folded(term, options)));
  return rows.map((row) => row.id).sort();
}

async function ranked(term: string, scope: string[]) {
  return joinPeopleSearchDocuments(
    getDb()
      .select({ id: users.id, tier: peopleSearchRelevance(term, true).mapWith(Number) })
      .from(users)
      .$dynamic(),
    true,
  )
    .where(inArray(users.id, scope))
    .orderBy(...peopleSearchOrder(term, true));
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
      const id = await makeUser({ [column]: `Mu\u00f1oz${marker}` });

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

    const rows = await ranked(`diaz${m}`, Object.keys(expected));

    expect(Object.fromEntries(rows.map((row) => [row.id, row.tier]))).toEqual(expected);
    expect(rows.map((row) => row.tier)).toEqual([...rows.map((row) => row.tier)].sort());
  });

  it('matches a composed first and last name exactly', async () => {
    const m = `r${uniqueId().slice(0, 12)}`;
    const id = await makeUser({ nameFirst: 'Facu', nameLast: `D\u00edaz${m}` });

    expect((await ranked(`facu diaz${m}`, [id]))[0].tier).toBe(PEOPLE_SEARCH_TIERS.nameExact);
  });

  it('treats folded wildcards as literal characters', async () => {
    const m = `r${uniqueId().slice(0, 12)}`;
    const id = await makeUser({ username: `${m}abc` });

    expect((await ranked(`${m}\uff05`, [id]))[0].tier).toBe(PEOPLE_SEARCH_TIERS.other);
    expect((await ranked(`${m}\uff3fbc`, [id]))[0].tier).toBe(PEOPLE_SEARCH_TIERS.other);
  });
});

describe('the canonical search starts from the same accounts', () => {
  /** What `GET /profiles/search` pages over, among the accounts the test wrote. */
  async function canonical(term: string, scope: string[], isFolded: boolean): Promise<string[]> {
    const rows = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          inArray(users.id, scope),
          peopleSearchPredicate(),
          inArray(
            users.id,
            canonicalExternalUserIdsQuery(peopleSearchSeed(term, { folded: isFolded })),
          ),
        ),
      );
    return rows.map((row) => row.id).sort();
  }

  it('refuses what the previous query refused to start from', async () => {
    const m = `r${uniqueId().slice(0, 12)}`;
    const plain = await makeUser({ nameFirst: m });
    const archived = await makeUser({ nameFirst: m, accountStatus: 'archived' });
    const restricted = await makeUser({ nameFirst: m, reputationTier: 'restricted' });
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
        sql`explain (costs off) select ${sql.raw('id')} from users where ${predicate}`,
      );
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    });
  }

  it.each(['alice', 'd\u00edaz', 'facu d\u00edaz', 'a%_b'])(
    'uses the trigram index for %s',
    async (term) => {
      const text = await plan(and(peopleSearchPredicate(), folded(term)) as SQL);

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

  it('leaves the previous query as it was', () => {
    const previous = getDb().dialect.sqlToQuery(peopleSearchMatch('alice')).sql;
    const joined = joinPeopleSearchDocuments(
      getDb().select({ id: users.id }).from(users).$dynamic(),
      false,
    ).toSQL().sql;

    expect(previous).not.toContain('people_search');
    expect(joined).not.toContain('people_search');
  });
});
