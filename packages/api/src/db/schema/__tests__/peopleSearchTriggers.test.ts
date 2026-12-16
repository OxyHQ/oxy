/**
 * The people-search documents (`peopleSearch.ts`, `peopleSearchTriggers.ts`,
 * migrations 0267, 0268 and 0269), against a REAL Postgres.
 *
 * The claim under test is that NO write path can leave an account or a saved
 * place with a document that disagrees with it. So the writes here are plain SQL
 * or plain inserts — no service code — which is what the image that predates the
 * documents does.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../../config/postgres';
import { organizationProfiles } from '../organizationProfiles';
import { peopleSearchDocuments, peopleSearchPlaces } from '../peopleSearch';
import {
  PEOPLE_SEARCH_ACCOUNTS_FILL_FUNCTION,
  PEOPLE_SEARCH_DOCUMENTS_VERSION,
  PEOPLE_SEARCH_ETHOS_DDL,
  PEOPLE_SEARCH_FIELD_CHARS,
  PEOPLE_SEARCH_FOLD_MAX_CHARS,
  PEOPLE_SEARCH_FOLD_VERSION,
  PEOPLE_SEARCH_FUNCTION_DDL,
  PEOPLE_SEARCH_PLACES_FILL_FUNCTION,
  PEOPLE_SEARCH_RANKS_DDL,
  PEOPLE_SEARCH_RANKS_LOCK_DDL,
  PEOPLE_SEARCH_TRIGGER_DDL,
  PEOPLE_SEARCH_TRIGGERS,
} from '../peopleSearchTriggers';
import { userLocations } from '../userLocations';
import { users } from '../users';

const migration = (name: string) =>
  readFileSync(join(__dirname, '..', '..', '..', '..', 'drizzle', name), 'utf8');

const unique = () => randomUUID().replace(/-/g, '');

async function account(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ color: 'teal', ...fields })
    .returning({ id: users.id });
  return row.id;
}

async function place(
  userId: string,
  fields: Partial<typeof userLocations.$inferInsert> = {},
): Promise<string> {
  const [row] = await getDb()
    .insert(userLocations)
    .values({ userId, locationKey: unique(), name: 'Home', ...fields })
    .returning({ id: userLocations.id });
  return row.id;
}

async function document(userId: string) {
  const [row] = await getDb()
    .select()
    .from(peopleSearchDocuments)
    .where(eq(peopleSearchDocuments.userId, userId));
  return row;
}

async function placeDocument(locationId: string) {
  const [row] = await getDb()
    .select()
    .from(peopleSearchPlaces)
    .where(eq(peopleSearchPlaces.locationId, locationId));
  return row;
}

/** The row version of a document: it changes only when the row is rewritten. */
async function version(userId: string): Promise<string> {
  const [row] = await getDb().execute<{ xmin: string }>(
    sql`select xmin::text as xmin from people_search_documents where user_id = ${userId}`,
  );
  return row.xmin;
}

async function fold(value: string): Promise<string> {
  const [row] = await getDb().execute<{ folded: string }>(
    sql`select people_search_fold_v1(${value}) as folded`,
  );
  return row.folded;
}

async function write(functionName: string, ids: string[]): Promise<number> {
  const [row] = await getDb().execute<{ written: number }>(
    sql`select ${sql.raw(functionName)}(${sql.param(ids)}::text[]) as written`,
  );
  return row.written;
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

describe('the installed functions and triggers', () => {
  it('read the Ethos columns as migration 0310 carries them, verbatim', () => {
    const ethos = migration('0310_ethos_people_search.sql');
    for (const ddl of PEOPLE_SEARCH_ETHOS_DDL) expect(ethos).toContain(`${ddl};`);
  });

  it('are the ones migrations 0268 and 0269 carry, verbatim', () => {
    const released = migration('0268_people_search_triggers.sql');
    for (const ddl of [...PEOPLE_SEARCH_FUNCTION_DDL, ...PEOPLE_SEARCH_TRIGGER_DDL]) {
      expect(released).toContain(`${ddl};`);
    }
    const ranks = migration('0269_people_search_document_ranks.sql');
    for (const ddl of PEOPLE_SEARCH_RANKS_DDL) expect(ranks).toContain(`${ddl};`);
    // The lock comes before anything that would take one on the documents.
    expect(ranks.indexOf(`${PEOPLE_SEARCH_RANKS_LOCK_DDL};`)).toBeGreaterThan(0);
    expect(ranks.indexOf(`${PEOPLE_SEARCH_RANKS_LOCK_DDL};`)).toBeLessThan(
      ranks.indexOf('ALTER TABLE'),
    );
  });

  it('write account documents of the current version only', async () => {
    const rows = await getDb().execute<{ name: string }>(sql`
      select proname as name from pg_proc where proname like 'people\_search\_account%'
      order by proname`);
    expect(rows.map((row) => row.name)).toEqual([
      'people_search_account_documents_v2',
      'people_search_accounts_fill_v2',
      'people_search_accounts_put_v2',
      'people_search_accounts_sync_v2',
    ]);
  });

  it('are all present and enabled', async () => {
    const rows = await getDb().execute<{ name: string; enabled: string }>(
      sql`select tgname as name, tgenabled as enabled from pg_trigger where not tgisinternal`,
    );
    const enabled = new Map(rows.map((row) => [row.name, row.enabled]));
    for (const name of Object.values(PEOPLE_SEARCH_TRIGGERS)) {
      expect([name, enabled.get(name)]).toEqual([name, 'O']);
    }
  });

  it('declare the fold immutable, which a query needs to fold its term once', async () => {
    const [row] = await getDb().execute<{ volatility: string }>(
      sql`select provolatile as volatility from pg_proc where proname = 'people_search_fold_v1'`,
    );
    expect(row.volatility).toBe('i');
  });

  it('index the documents by trigram and by name prefix', async () => {
    const rows = await getDb().execute<{ indexname: string; indexdef: string }>(
      sql`select indexname, indexdef from pg_indexes
          where tablename in ('people_search_documents', 'people_search_places')`,
    );
    const definitions = new Map(rows.map((row) => [row.indexname, row.indexdef]));
    for (const name of [
      'people_search_documents_search_text_trgm_idx',
      'people_search_places_search_text_trgm_idx',
    ]) {
      expect(definitions.get(name)).toContain('gin_trgm_ops');
    }
    for (const column of ['username', 'name_first', 'name_last', 'name_display']) {
      expect(definitions.get(`people_search_documents_${column}_prefix_idx`)).toContain(
        `(${column} text_pattern_ops)`,
      );
    }
  });
});

describe('an account and its document', () => {
  it('is written on insert, folded, one field per line', async () => {
    const tag = unique().slice(0, 8);
    const id = await account({
      username: `facudiaz${tag}`,
      nameFirst: ' Facu ',
      nameLast: 'D\u00edaz',
      nameDisplay: '\uff26\uff41\uff43\uff55 D\u00edaz',
      description: 'L\u00ednea uno\nL\u00ednea dos',
    });

    expect(await document(id)).toEqual({
      userId: id,
      foldVersion: PEOPLE_SEARCH_DOCUMENTS_VERSION,
      username: `facudiaz${tag}`,
      nameFirst: 'facu',
      nameLast: 'diaz',
      nameDisplay: 'facu diaz',
      searchText: `facudiaz${tag}\nfacu\ndiaz\nfacu diaz\nlinea uno linea dos`,
      listable: true,
      type: 'local',
      kind: 'personal',
      rankWeight: expect.any(Number),
      usernameLength: 8 + tag.length,
    });
  });

  it.each([
    ['an archived account', { accountStatus: 'archived' as const }, { listable: false }],
    ['a restricted account', { ethosTier: 'restricted' as const }, { listable: false }],
    ['a private account', { privacyIsPrivateAccount: true }, { listable: false }],
    ['a federated account', { type: 'federated' as const }, { type: 'federated' }],
    ['a bot', { kind: 'bot' as const }, { kind: 'bot' }],
    ['an ethos weight', { ethosRankWeight: 7.5 }, { rankWeight: 7.5 }],
  ])(
    'carries what a search needs of %s, from an insert and an update',
    async (_case, source, carried) => {
      expect(await document(await account(source))).toMatchObject(carried);

      const id = await account();
      const before = await document(id);
      await getDb().update(users).set(source).where(eq(users.id, id));

      expect(await document(id)).toEqual({ ...before, ...carried });
    },
  );

  it('carries that an account is an organization', async () => {
    const id = await getDb().transaction(async (tx) => {
      const [row] = await tx
        .insert(users)
        .values({ color: 'teal', kind: 'organization' })
        .returning({ id: users.id });
      await tx.insert(organizationProfiles).values({ accountId: row.id });
      return row.id;
    });

    expect(await document(id)).toMatchObject({ kind: 'organization', listable: true });

    const later = await account();
    await getDb().transaction(async (tx) => {
      await tx.update(users).set({ kind: 'organization' }).where(eq(users.id, later));
      await tx.insert(organizationProfiles).values({ accountId: later });
    });

    expect(await document(later)).toMatchObject({ kind: 'organization' });
  });

  it('measures the username as it is stored, not as it folds', async () => {
    // One ligature, two letters once folded.
    const id = await account({ username: ` \ufb01${unique()} ` });

    const row = await document(id);
    expect(row.usernameLength).toBe(33);
    expect(row.username).toHaveLength(34);
  });

  it('is written for an account with nothing to search', async () => {
    const id = await account({ nameFirst: '\u0301', description: '' });

    expect(await document(id)).toMatchObject({
      username: null,
      nameFirst: null,
      nameLast: null,
      nameDisplay: null,
      searchText: '',
    });
  });

  it.each([
    ['username', 'username'],
    ['nameFirst', 'name_first'],
    ['nameLast', 'name_last'],
    ['nameDisplay', 'name_display'],
    ['description', 'description'],
  ])('follows a change of %s made in plain SQL', async (_property, column) => {
    const id = await account();
    // A username is lowercase (`users_username_lowercase_check`); every other column keeps its capital.
    const value = `${column === 'username' ? 'z' : 'Z'}\u00f6e${unique()}`;

    await getDb().execute(
      sql`update users set ${sql.identifier(column)} = ${value} where id = ${id}`,
    );
    expect((await document(id)).searchText).toBe(`zoe${value.slice(3)}`);

    await getDb().execute(sql`update users set ${sql.identifier(column)} = null where id = ${id}`);
    expect((await document(id)).searchText).toBe('');
  });

  it('is left alone by an update of anything else, or of the same values', async () => {
    const id = await account({ nameFirst: 'Ada' });
    const before = await version(id);

    await getDb().execute(
      sql`update users set bio = 'x', verified = true, name_first = name_first,
            ethos_rank_weight = ethos_rank_weight where id = ${id}`,
    );

    expect(await version(id)).toBe(before);
  });

  it('follows an upsert and a statement that changes many accounts', async () => {
    const ids = [await account(), await account(), await account()];
    await getDb().execute(sql`
      insert into users (id, color, name_first) values (${ids[0]}, 'teal', 'x')
      on conflict (id) do update set name_first = 'Jos\u00e9'
    `);
    expect((await document(ids[0])).nameFirst).toBe('jose');

    await getDb().execute(
      sql`update users set name_last = 'Pe\u00f1a' where id = any(${sql.param(ids)}::text[])`,
    );
    for (const id of ids) expect((await document(id)).nameLast).toBe('pena');
  });

  it('is deleted with the account', async () => {
    const id = await account({ nameFirst: 'Ada' });
    const locationId = await place(id, { city: 'M\u00e1laga' });

    await getDb().delete(users).where(eq(users.id, id));

    expect(await document(id)).toBeUndefined();
    expect(await placeDocument(locationId)).toBeUndefined();
  });
});

describe('a saved place and its document', () => {
  it('is written on insert and follows every searched column', async () => {
    const id = await account();
    const locationId = await place(id, {
      name: 'Caf\u00e9',
      city: 'M\u00e1laga',
      country: 'Espa\u00f1a',
    });
    expect(await placeDocument(locationId)).toEqual({
      locationId,
      userId: id,
      foldVersion: PEOPLE_SEARCH_FOLD_VERSION,
      searchText: 'cafe\nmalaga\nespana',
    });

    await getDb().execute(
      sql`update user_locations set city = null, name = 'Oficina' where id = ${locationId}`,
    );
    expect((await placeDocument(locationId)).searchText).toBe('oficina\nespana');

    const other = await account();
    await getDb().execute(
      sql`update user_locations set user_id = ${other} where id = ${locationId}`,
    );
    expect((await placeDocument(locationId)).userId).toBe(other);
  });

  it('is deleted with the place', async () => {
    const locationId = await place(await account());

    await getDb().delete(userLocations).where(eq(userLocations.id, locationId));

    expect(await placeDocument(locationId)).toBeUndefined();
  });
});

describe('the fill the backfill calls', () => {
  it('write nothing over documents that already agree', async () => {
    const id = await account({ nameFirst: 'Ada' });
    const locationId = await place(id);

    expect(await write(PEOPLE_SEARCH_ACCOUNTS_FILL_FUNCTION, [id])).toBe(0);
    expect(await write(PEOPLE_SEARCH_PLACES_FILL_FUNCTION, [locationId])).toBe(0);
  });

  it('create a missing document and repair a wrong or older one', async () => {
    const missing = await account({ nameFirst: 'Ada' });
    const wrong = await account({ nameFirst: 'Grace' });
    const older = await account({ nameFirst: 'Edith' });
    await getDb().execute(sql`delete from people_search_documents where user_id = ${missing}`);
    await getDb().execute(
      sql`update people_search_documents set search_text = 'drift' where user_id = ${wrong}`,
    );
    // As version 1 left it: the text alone, listed by nobody.
    await getDb().execute(
      sql`update people_search_documents set fold_version = 1, listable = false, rank_weight = 0
          where user_id = ${older}`,
    );

    expect(
      await write(PEOPLE_SEARCH_ACCOUNTS_FILL_FUNCTION, [missing, wrong, older, 'nobody']),
    ).toBe(3);

    expect((await document(missing)).nameFirst).toBe('ada');
    expect((await document(wrong)).searchText).toBe('grace');
    expect(await document(older)).toMatchObject({
      foldVersion: PEOPLE_SEARCH_DOCUMENTS_VERSION,
      listable: true,
    });
  });

  /** Resolves once some backend is waiting on a lock held by `holder`. */
  async function blockedOn(holder: number): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const [row] = await getDb().execute<{ waiting: boolean }>(sql`
        select exists (
          select 1 from pg_stat_activity where ${holder} = any(pg_blocking_pids(pid))
        ) as waiting
      `);
      if (row.waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('the contender never waited, so this test proved nothing');
  }

  it('wait for a writer of the same account and then read its values', async () => {
    const id = await account({ nameFirst: 'Before' });
    await getDb().execute(
      sql`update people_search_documents set search_text = 'stale' where user_id = ${id}`,
    );
    let written: Promise<number> | undefined;

    await getDb().transaction(async (writer) => {
      const [backend] = await writer.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      await writer.execute(sql`update users set name_first = 'After' where id = ${id}`);
      written = write(PEOPLE_SEARCH_ACCOUNTS_FILL_FUNCTION, [id]);
      await blockedOn(backend.pid);
    });

    // The writer's trigger already wrote the new name: nothing is left to do.
    expect(await written).toBe(0);
    expect((await document(id)).nameFirst).toBe('after');
  });

  it('make a later writer wait, and let it write last', async () => {
    const id = await account({ nameFirst: 'Before' });
    await getDb().execute(sql`delete from people_search_documents where user_id = ${id}`);
    let update: Promise<unknown> | undefined;

    await getDb().transaction(async (backfill) => {
      const [backend] = await backfill.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      await backfill.execute(
        sql`select ${sql.raw(PEOPLE_SEARCH_ACCOUNTS_FILL_FUNCTION)}(${sql.param([id])}::text[])`,
      );
      // `then` starts it: a drizzle query does nothing until it is awaited.
      update = getDb()
        .execute(sql`update users set name_first = 'After' where id = ${id}`)
        .then(() => undefined);
      await blockedOn(backend.pid);
    });
    await update;

    expect((await document(id)).nameFirst).toBe('after');
  });
});

describe('the fold', () => {
  it.each([
    ['an accent left out', 'facu diaz', 'Facu D\u00edaz'],
    ['an accent added', 'facu d\u00edaz', 'Facu Diaz'],
    ['capitals', 'D\u00cdAZ', 'diaz'],
    ['a tilde', 'nino', 'Ni\u00f1o'],
    ['a composed term for a decomposed name', 'D\u00edaz', 'Di\u0301az'],
    ['a decomposed term for a composed name', 'Di\u0301az', 'D\u00edaz'],
    ['a fullwidth name', 'judit', '\uff2a\uff55\uff44\uff49\uff54'],
    ['a fullwidth term', '\uff4a\uff55\uff44\uff49\uff54', 'Judit'],
    ['a mathematical bold name', 'judit', '\u{1d409}\u{1d42e}\u{1d41d}\u{1d422}\u{1d42d}'],
    ['a circled name', 'judit', '\u24bf\u24e4\u24d3\u24d8\u24e3'],
    ['a struck-through name', 'judit', 'J\u0336u\u0336d\u0336i\u0336t\u0336'],
    ['a ligature', 'sofia', 'So\ufb01a'],
    ['a stroked l', 'lukasz', '\u0141ukasz'],
    ['a slashed o', 'soren', 'S\u00f8ren'],
    ['a dotted capital i', 'ilker', '\u0130lker'],
    ['Greek accents', '\u03b1\u03bb\u03b5\u03be\u03b7', '\u0391\u03bb\u03ad\u03be\u03b7'],
    ['a Cyrillic diaeresis', '\u0430\u043b\u0435\u043d\u0430', '\u0410\u043b\u0451\u043d\u0430'],
    ['Hangul', '\ud55c\uae00', '\ud55c\uae00'],
    ['halfwidth katakana', '\u30ac\u30a4\u30c9', '\uff76\uff9e\uff72\uff84\uff9e'],
    ['a non-breaking space', 'facu diaz', 'Facu\u00a0D\u00edaz'],
    ['a newline', 'facu diaz', 'Facu\nD\u00edaz'],
  ])('brings together %s', async (_case, typed, stored) => {
    expect(await fold(stored)).toContain(await fold(typed));
  });

  it.each([
    ['a voiced kana and its unvoiced one', '\u304b\u304d', '\u304b\u304e'],
    ['different letters', 'dias', 'D\u00edaz'],
  ])('keeps apart %s', async (_case, typed, stored) => {
    expect(await fold(stored)).not.toContain(await fold(typed));
  });

  it('gives the same answer for a long value as for its pieces', async () => {
    // Long enough to be folded in several pieces.
    const long = 'D\u00edaz \uff2a\uff55 '.repeat(400);

    expect(await fold(long)).toBe('diaz ju '.repeat(400));
  });

  it('reads a bounded part of a value', async () => {
    expect(await fold('\u00e9'.repeat(PEOPLE_SEARCH_FOLD_MAX_CHARS + 50))).toHaveLength(
      PEOPLE_SEARCH_FOLD_MAX_CHARS,
    );
  });

  it('writes an account whatever is in it, within the caps and quickly', async () => {
    // Long runs of combining marks in descending class order are the worst case
    // of normalisation; the ligature U+FDFA expands eighteenfold.
    const marks = '\u0f73\u05b0'.repeat(100_000);
    const id = await account({ description: 'x' });
    const started = Date.now();

    await getDb().execute(sql`
      update users set description = ${marks},
        name_display = ${'\ufdfa'.repeat(700)}
      where id = ${id}
    `);

    // Unbounded, the marks alone would take hours.
    expect(Date.now() - started).toBeLessThan(5_000);
    const row = await document(id);
    expect(row.nameDisplay).toHaveLength(PEOPLE_SEARCH_FIELD_CHARS);
    expect(row.searchText.length).toBeLessThanOrEqual(
      PEOPLE_SEARCH_FIELD_CHARS + 1 + PEOPLE_SEARCH_FOLD_MAX_CHARS,
    );
  });
});
