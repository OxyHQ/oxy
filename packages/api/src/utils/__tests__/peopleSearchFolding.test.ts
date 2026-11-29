/**
 * People search finds a name however it is typed — against a REAL Postgres.
 *
 * Accents, compatibility letter forms and case are folded on BOTH sides
 * (`db/peopleSearchFold.ts`), so every case here stores one spelling and
 * searches another. The folding runs in the database, which is the only place
 * these assertions can be made: a mocked query cannot tell `normalize()` from
 * nothing.
 *
 * The wildcard cases are the security half. Folding turns `％`, `＿` and `＼`
 * into `%`, `_` and `\`, so a term escaped before it is folded would reach LIKE
 * with live wildcards.
 *
 * The whole run shares one database, so every query is scoped to the ids the
 * test wrote.
 */

import { randomUUID } from 'node:crypto';
import { and, inArray, type SQL, sql } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { insertAccountFixture } from '../../db/__fixtures__/accountIdentity';
import {
  foldedSearchTerm,
  foldSearchColumn,
  foldSearchText,
  searchTermShape,
} from '../../db/peopleSearchFold';
import { userLocations } from '../../db/schema/userLocations';
import { users } from '../../db/schema/users';
import {
  normalizePeopleSearchTerm,
  PEOPLE_SEARCH_TIERS,
  peopleSearchMatch,
  peopleSearchOrder,
  peopleSearchRelevance,
} from '../profileQuery';

const uniqueId = () => randomUUID().replace(/-/g, '');

/** A row with nothing searchable but what the test gives it. */
async function makeUser(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const id = uniqueId();
  await insertAccountFixture({ id, username: `u${id}`, ...fields });
  return id;
}

/** Ids matching `predicate`, restricted to the ids this test wrote. */
async function idsMatching(predicate: SQL, scope: string[]): Promise<string[]> {
  const rows = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, scope), predicate));
  return rows.map((row) => row.id).sort();
}

async function matches(term: string, id: string): Promise<boolean> {
  return (await idsMatching(peopleSearchMatch(term), [id])).length === 1;
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

/** `[what is typed, what is stored]`, spelled with escapes where bytes matter. */
const SPELLINGS: ReadonlyArray<readonly [string, string, string]> = [
  ['an accent left out', 'facu diaz', 'Facu D\u00edaz'],
  ['an accent added', 'facu d\u00edaz', 'Facu Diaz'],
  ['capitals', 'FACU DIAZ', 'Facu D\u00edaz'],
  ['an accented capital', 'D\u00cdAZ', 'diaz'],
  ['a tilde left out', 'nino', 'Ni\u00f1o'],
  ['a tilde added', 'ni\u00f1o', 'Nino'],
  ['a composed term for a decomposed name', 'D\u00edaz', 'Di\u0301az'],
  ['a decomposed term for a composed name', 'Di\u0301az', 'D\u00edaz'],
  ['a fullwidth name', 'judit', '\uff2a\uff55\uff44\uff49\uff54'],
  ['a fullwidth term', '\uff4a\uff55\uff44\uff49\uff54', 'Judit'],
  ['a mathematical bold name', 'judit', '\u{1d409}\u{1d42e}\u{1d41d}\u{1d422}\u{1d42d}'],
  ['a circled name', 'judit', '\u24bf\u24e4\u24d3\u24d8\u24e3'],
  ['a struck-through name', 'judit', 'J\u0336u\u0336d\u0336i\u0336t\u0336'],
  ['a ligature', 'sofia', 'So\ufb01a'],
  ['a stroked l', 'lukasz', '\u0141ukasz'],
  ['a stroked l typed', '\u0142ukasz', 'Lukasz'],
  ['a slashed o', 'soren', 'S\u00f8ren'],
  ['a dotted capital i', 'ilker', '\u0130lker'],
  ['Greek accents', '\u03b1\u03bb\u03b5\u03be\u03b7', '\u0391\u03bb\u03ad\u03be\u03b7'],
  ['a Cyrillic diaeresis', '\u0430\u043b\u0435\u043d\u0430', '\u0410\u043b\u0451\u043d\u0430'],
  ['Hangul, unchanged', '\ud55c\uae00', '\ud55c\uae00'],
  ['voiced kana, unchanged', '\u304c\u3063\u3053\u3046', '\u304c\u3063\u3053\u3046'],
  ['halfwidth katakana', '\u30ac\u30a4\u30c9', '\uff76\uff9e\uff72\uff84\uff9e'],
  ['a non-breaking space', 'facu diaz', 'Facu\u00a0D\u00edaz'],
];

describe('peopleSearchMatch — however the text is typed', () => {
  it.each(SPELLINGS)('finds %s', async (_case, term, stored) => {
    const id = await makeUser({ nameDisplay: stored });

    expect(await matches(term, id)).toBe(true);
  });

  it.each(['username', 'nameFirst', 'nameLast', 'nameDisplay', 'description'] as const)(
    'folds %s',
    async (column) => {
      const marker = uniqueId().slice(0, 10);
      const id = await makeUser({ [column]: `Mu\u00f1oz${marker}` });

      expect(await matches(`munoz${marker}`, id)).toBe(true);
    },
  );

  it('folds location names, cities and countries under includeLocations', async () => {
    const marker = uniqueId().slice(0, 10);
    const byName = await makeUser();
    const byCity = await makeUser();
    const byCountry = await makeUser();
    const elsewhere = await makeUser();
    const scope = [byName, byCity, byCountry, elsewhere];
    await getDb()
      .insert(userLocations)
      .values([
        { userId: byName, locationKey: 'home', name: `Caf\u00e9 ${marker}` },
        { userId: byCity, locationKey: 'home', name: 'Home', city: `M\u00e1laga ${marker}` },
        { userId: byCountry, locationKey: 'home', name: 'Home', country: `Per\u00fa ${marker}` },
        { userId: elsewhere, locationKey: 'home', name: 'Home', city: 'Nowhere' },
      ]);
    const found = (term: string) =>
      idsMatching(peopleSearchMatch(term, { includeLocations: true }), scope);

    expect(await found(`cafe ${marker}`)).toEqual([byName]);
    expect(await found(`malaga ${marker}`)).toEqual([byCity]);
    expect(await found(`peru ${marker}`)).toEqual([byCountry]);
  });

  it('combines profile and location matches, each account once', async () => {
    const marker = uniqueId().slice(0, 10);
    const both = await makeUser({ nameDisplay: `San Jos\u00e9 ${marker}` });
    const located = await makeUser();
    const named = await makeUser({ description: `from san jose ${marker}` });
    const elsewhere = await makeUser();
    const scope = [both, located, named, elsewhere];
    await getDb()
      .insert(userLocations)
      .values([
        { userId: both, locationKey: 'home', name: 'Home', city: `San Jose ${marker}` },
        { userId: both, locationKey: 'work', name: 'Work', city: `San Jos\u00e9 ${marker}` },
        { userId: located, locationKey: 'home', name: 'Home', city: `San Jos\u00e9 ${marker}` },
      ]);

    expect(
      await idsMatching(peopleSearchMatch(`san jose ${marker}`, { includeLocations: true }), scope),
    ).toEqual([both, located, named].sort());
  });

  it('does not take a voiced kana for its unvoiced one', async () => {
    const id = await makeUser({ nameDisplay: '\u304b\u304e\u3063\u3053' });

    // `かき` against a stored `かぎ…`: only a decomposition left apart would match.
    expect(await matches('\u304b\u304d', id)).toBe(false);
    expect(await matches('\u304b\u304e\u3063', id)).toBe(true);
  });

  it('keeps names that differ by a letter apart', async () => {
    const id = await makeUser({ nameDisplay: 'D\u00edaz' });

    expect(await matches('dias', id)).toBe(false);
  });
});

describe('peopleSearchMatch — short terms, folded', () => {
  it.each([
    ['di', 'D\u00edaz'],
    ['\u00e9', 'Eva'],
    ['e', '\u00c9va'],
    ['\u00f1u', 'Nuria'],
    ['\uff4a\uff55', 'Judit'],
    ['lu', '\u0141ucja'],
  ])('prefix-matches %s against %s', async (term, stored) => {
    for (const column of ['nameFirst', 'nameLast', 'nameDisplay'] as const) {
      const id = await makeUser({ [column]: stored });

      expect(await matches(term, id)).toBe(true);
    }
  });

  it('stays anchored to the start', async () => {
    const id = await makeUser({ nameFirst: 'D\u00edaz' });

    expect(await matches('az', id)).toBe(false);
  });

  it('chooses the branch by the folded length', async () => {
    // Three characters as typed, two once folded: a prefix match, not a
    // two-character substring the trigram index could not serve.
    const starts = await makeUser({ nameFirst: 'Eamon' });
    const contains = await makeUser({ nameFirst: 'Bea' });

    expect(await idsMatching(peopleSearchMatch('e\u0301a'), [starts, contains])).toEqual([starts]);
  });

  it('accepts a name that folding makes longer than an index entry', async () => {
    // One `ﷺ` decomposes to eighteen characters, and the prefix keys are b-trees.
    const noise = Array.from({ length: 400 }, () => `\ufdfa${uniqueId().slice(0, 4)}`).join('');
    const id = await makeUser({ nameFirst: `Zq${noise}`, nameDisplay: `Zq${noise}` });

    expect(await matches('zq', id)).toBe(true);
  });
});

describe('peopleSearchMatch — a term cannot widen the pattern', () => {
  it('matches fullwidth wildcards literally', async () => {
    const marker = uniqueId().slice(0, 8);
    const literal = await makeUser({ nameFirst: `a%_${marker}` });
    const decoy = await makeUser({ nameFirst: `axyb${marker}` });
    const scope = [literal, decoy];
    const found = (term: string) => idsMatching(peopleSearchMatch(term), scope);

    // U+FF05 and U+FF3F fold to `%` and `_`.
    expect(await found(`a\uff05\uff3f${marker}`)).toEqual([literal]);
    // So do the small forms U+FE6A and U+FE4D.
    expect(await found(`a\ufe6a\ufe4d${marker}`)).toEqual([literal]);
    // A fullwidth backslash (U+FF3C) must not escape what follows it.
    expect(await found(`a\uff3c\uff05\uff3f${marker}`)).toEqual([]);
    expect(await found(`a\ufe68%_${marker}`)).toEqual([]);
  });

  it('finds a stored backslash, fullwidth or not', async () => {
    const marker = uniqueId().slice(0, 8);
    const ascii = await makeUser({ nameFirst: `a\\b${marker}` });
    const fullwidth = await makeUser({ nameFirst: `a\uff3cb${marker}` });
    const without = await makeUser({ nameFirst: `ab${marker}` });
    const scope = [ascii, fullwidth, without];

    for (const term of [`a\\b${marker}`, `a\uff3cb${marker}`]) {
      expect(await idsMatching(peopleSearchMatch(term), scope)).toEqual([ascii, fullwidth].sort());
    }
    // A trailing one would be an invalid pattern if it reached LIKE unescaped.
    expect(await idsMatching(peopleSearchMatch(`${marker}\uff3c`), scope)).toEqual([]);
  });

  it.each([
    '\uff05',
    '\uff3f',
    '\uff05\uff05',
    '\uff3f\uff3f',
    '\uff05\uff05\uff05',
    '\uff3f\uff3f\uff3f',
    '%\uff05%',
  ])('does not let %s match an ordinary name', async (term) => {
    const id = await makeUser({ nameFirst: 'Judit', nameLast: 'Marin', description: 'writes' });

    expect(await idsMatching(peopleSearchMatch(term, { includeLocations: true }), [id])).toEqual(
      [],
    );
  });

  it.each(['\u0301', '\u0301\u0301\u0301', '\u0336 \u0336', '\u00a8'])(
    'matches nobody for a term that folds to nothing (%j)',
    async (term) => {
      const id = await makeUser({ nameFirst: 'Judit', nameLast: 'de Marin', description: 'a b' });

      expect(await idsMatching(peopleSearchMatch(term, { includeLocations: true }), [id])).toEqual(
        [],
      );
    },
  );
});

describe('peopleSearchRelevance — folded like the match', () => {
  async function tiers(term: string, scope: string[]): Promise<Record<string, number>> {
    const rows = await getDb()
      .select({ id: users.id, tier: peopleSearchRelevance(term).mapWith(Number) })
      .from(users)
      .where(inArray(users.id, scope));
    return Object.fromEntries(rows.map((row) => [row.id, row.tier]));
  }

  const marker = () => `r${uniqueId().slice(0, 12)}`;

  it.each([
    ['typed without the accent', (m: string) => `diaz${m}`, (m: string) => `D\u00edaz${m}`],
    ['typed with the accent', (m: string) => `d\u00edaz${m}`, (m: string) => `Diaz${m}`],
    [
      'stored fullwidth',
      (m: string) => `judit${m}`,
      (m: string) => `\uff2a\uff55\uff44\uff49\uff54${m}`,
    ],
  ])('assigns each clause its tier, %s', async (_case, typed, stored) => {
    const m = marker();
    const term = typed(m);
    const name = stored(m);
    const plain = { nameFirst: null, nameLast: null, description: null } as const;
    const T = PEOPLE_SEARCH_TIERS;
    const cases: Array<[Partial<typeof users.$inferInsert>, number]> = [
      [{ ...plain, nameDisplay: name }, T.nameExact],
      [{ ...plain, nameFirst: name }, T.nameExact],
      [{ ...plain, nameFirst: 'Ada', nameLast: name }, T.nameExact],
      [{ ...plain, nameDisplay: `${name}son` }, T.namePrefix],
      [{ ...plain, nameDisplay: `Notas de ${name}` }, T.namePrefix],
      [{ ...plain, nameDisplay: `zz${name}zz` }, T.substring],
      [{ ...plain, description: `about ${name}` }, T.other],
    ];
    const expected: Record<string, number> = {};
    for (const [fields, tier] of cases) {
      expected[await makeUser(fields)] = tier;
    }

    expect(await tiers(term, Object.keys(expected))).toEqual(expected);
  });

  it('ranks an accented query as the exact handle it spells', async () => {
    const m = marker();
    const local = await makeUser({ username: `diaz${m}` });
    const federated = await makeUser({ username: `diaz${m}@host.example`, type: 'federated' });
    const longer = await makeUser({ username: `diaz${m}more` });

    expect(await tiers(`D\u00edaz${m}`, [local, federated, longer])).toEqual({
      [local]: PEOPLE_SEARCH_TIERS.exactHandle,
      [federated]: PEOPLE_SEARCH_TIERS.exactHandle,
      [longer]: PEOPLE_SEARCH_TIERS.usernamePrefix,
    });
  });

  it('matches a composed first + last name exactly, accents ignored', async () => {
    const m = marker();
    const id = await makeUser({ nameFirst: 'Facu', nameLast: `D\u00edaz${m}` });

    expect(await tiers(`facu diaz${m}`, [id])).toEqual({ [id]: PEOPLE_SEARCH_TIERS.nameExact });
  });

  it('orders an exact name typed without its accent above a mere substring', async () => {
    const m = marker();
    const exact = await makeUser({
      username: `a${uniqueId()}@host.example`,
      type: 'federated',
      nameDisplay: `Facu D\u00edaz${m}`,
    });
    const substring = await makeUser({
      nameDisplay: `ClubFacu Diaz${m}`,
      reputationRankWeight: 99,
    });

    const rows = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, [exact, substring]), peopleSearchMatch(`facu diaz${m}`)))
      .orderBy(...peopleSearchOrder(`facu diaz${m}`));

    expect(rows.map((row) => row.id)).toEqual([exact, substring]);
  });

  it('treats folded wildcards as literal characters', async () => {
    const m = marker();
    const id = await makeUser({ username: `${m}abc` });

    expect(await tiers(`${m}\uff05`, [id])).toEqual({ [id]: PEOPLE_SEARCH_TIERS.other });
    expect(await tiers(`${m}\uff3fbc`, [id])).toEqual({ [id]: PEOPLE_SEARCH_TIERS.other });
  });
});

describe('the folding itself', () => {
  const CORPUS = [
    ...SPELLINGS.flatMap(([, typed, stored]) => [typed, stored]),
    // Every printable ASCII character, which the column side only lowercases.
    String.fromCharCode(...Array.from({ length: 95 }, (_, index) => 32 + index)),
    '  Facu  ',
    '\u3000Facu\u3000',
    '\u00a8',
    '\u0301',
    '\ufdfa',
    '\uff05\uff3f\uff3c',
    '\u1e9e\u00df\u00e6\u0153',
  ];

  it('folds a column exactly as it folds a term', async () => {
    for (const value of CORPUS) {
      const bound = sql`${value}::text`;
      const [row] = await getDb().execute<{ column: string; term: string }>(
        sql`select ${foldSearchColumn(bound)} as "column", ${foldSearchText(bound)} as term`,
      );

      expect(row.column).toBe(row.term);
    }
  });

  it('sees a term in the application as long, and as spaced, as the database', async () => {
    // The query shape is chosen from the application's reading of the term.
    for (const value of CORPUS) {
      const [row] = await getDb().execute<{ length: number; spaced: boolean }>(
        sql`select char_length(${foldedSearchTerm(value)})::int as length,
          position(' ' in ${foldedSearchTerm(value)}) > 0 as spaced`,
      );
      const shape = searchTermShape(value);

      expect([value, Array.from(shape).length, shape.includes(' ')]).toEqual([
        value,
        row.length,
        row.spaced,
      ]);
    }
  });

  it('strips a leading fullwidth or small at sign as it does an ASCII one', () => {
    for (const at of ['@', '\uff20', '\ufe6b']) {
      expect(normalizePeopleSearchTerm(`${at}judit`)).toBe('judit');
    }
  });
});
