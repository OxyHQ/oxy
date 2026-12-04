/**
 * postgres.js 3.x retries a prepared query the server refused (0A000 after a
 * migration, 26000 when the statement is gone) with its parameters ALREADY
 * serialised, so a boolean `true` is stored as `false`, bytes as the hex of
 * their hex and `sql.json()` as a jsonb string. Every client
 * `openPostgresClient` builds is guarded (`retryGuard.ts`); these hold it on a
 * live server, through every way a query reaches a connection.
 *
 * Without the guard the outside-a-transaction cases fail with exactly that
 * corruption (checked by removing the `guardRetriedParameters` call from
 * `openPostgresClient`). Skipped without `OXYDB_TEST_ADMIN_URL`; postgres.js
 * only.
 */

import type postgres from 'postgres';
import { openPostgresClient } from '../client';
import { sqlStateOf } from '../pgErrors';
import { guardRetriedParameters } from '../retryGuard';
import { createTestDatabase, dropTestDatabase } from '../testing';
import { TEST_DRIVER, openLiveClient } from './support/liveDriver';
import { POSTGRES_JS_4 } from './support/postgresMajor';

const ADMIN_URL = process.env.OXYDB_TEST_ADMIN_URL;
// postgres.js 3.x only: preparedStatements and the retry guard are not supported on 4.x (yet).
const describeLive =
  ADMIN_URL && TEST_DRIVER === 'postgres-js' && !POSTGRES_JS_4 ? describe : describe.skip;

const DDL = `
  create table flips (
    id integer primary key, flag boolean, raw bytea, day date, at timestamptz, tags text[], doc jsonb
  );
  insert into flips (id) select generate_series(1, 10);
`;

/** What every write below must leave on the server. */
const WANTED = {
  flag: true,
  raw: '\\x6162',
  day: '2026-11-30',
  at: '2026-11-30 23:59:59.123',
  tags: '{a,"b c"}',
  doc_type: 'object',
  doc: '{"a": 1, "b": [true, "x"]}',
};

type Runner = postgres.Sql | postgres.TransactionSql | postgres.ReservedSql;

/** An array parameter on either major: 3.x wraps it with `sql.array`, which 4.x removed (a plain array binds). */
function arrayParam(sql: Runner, values: string[]): unknown {
  const wrap: unknown = Reflect.get(sql, 'array');
  return typeof wrap === 'function' ? wrap.call(sql, values) : values;
}

/** One write binding every value whose serialiser is not idempotent, prepared by default. */
const write = (sql: Runner, id: number) => sql`
  update flips set flag = ${true}, raw = ${Buffer.from('ab')}, day = ${'2026-11-30'},
    at = ${new Date('2026-11-30T23:59:59.123Z')}, tags = ${arrayParam(sql, ['a', 'b c']) as string},
    doc = ${sql.json({ a: 1, b: [true, 'x'] })}
  where id = ${id} returning *`;

describeLive(
  'a prepared query postgres.js retries binds the caller’s values (live Postgres)',
  () => {
    let url = '';
    let column = 0;

    async function admin(statement: string): Promise<Record<string, unknown>[]> {
      const client = openLiveClient(url, 'postgres-js');
      try {
        return await client.query(statement);
      } finally {
        await client.close();
      }
    }

    const stored = async (id: number) =>
      (
        await admin(`select flag, raw::text as raw, day::text as day, (at at time zone 'UTC')::text as at, tags::text as tags,
        jsonb_typeof(doc) as doc_type, doc::text as doc from flips where id = ${id}`)
      )[0];

    /** A migration that changes the result type of every `returning *` on flips. */
    const migrate = () => {
      column += 1;
      return admin(`alter table flips add column extra_${column} integer`);
    };

    /**
     * One connection, so a statement prepared by one query is the one the next
     * reuses; connected before the first write, because `sql.array()` reads the
     * array types postgres.js loads when it connects (an unrelated postgres.js
     * quirk: an array built before then binds as text).
     */
    async function pool(): Promise<postgres.Sql> {
      const sql = openPostgresClient(url, { client: { max: 1, onnotice: () => undefined } });
      await sql`select 1`;
      return sql;
    }

    beforeAll(async () => {
      url = await createTestDatabase({
        adminUrl: ADMIN_URL,
        driver: 'postgres-js',
        migrate: async (databaseUrl) => {
          const client = openLiveClient(databaseUrl, 'postgres-js');
          try {
            await client.exec(DDL);
          } finally {
            await client.close();
          }
        },
      });
    }, 60_000);

    afterAll(async () => {
      if (url) await dropTestDatabase(url, { driver: 'postgres-js' });
    }, 60_000);

    it('is installed on the client’s Query class once', async () => {
      const sql = await pool();
      expect(guardRetriedParameters(sql)).toBe('already-installed');
      void sql.end({ timeout: 0 });
    });

    it.each([
      ['0A000, a migration changed the result type', 1, migrate],
      ['26000, the statement is gone', 2, null],
    ] as const)('the pool, after %s', async (_case, id, before) => {
      const sql = await pool();
      try {
        await write(sql, id);
        await write(sql, id); // prepared on the connection
        await admin(`update flips set flag = false, raw = null, doc = null where id = ${id}`);
        if (before) await before();
        else await sql`deallocate all`;
        await write(sql, id); // refused, retried by postgres.js
        expect(await stored(id)).toEqual(WANTED);
      } finally {
        await sql.end({ timeout: 5 });
      }
    });

    it('unsafe(…, { prepare: true }), after 0A000', async () => {
      const sql = await pool();
      const text =
        'update flips set flag = $1, raw = $2, day = $3, at = $4, tags = $5, doc = $6 where id = $7 returning *';
      const values = () => [
        true,
        Buffer.from('ab'),
        '2026-11-30',
        new Date('2026-11-30T23:59:59.123Z'),
        arrayParam(sql, ['a', 'b c']) as string,
        sql.json({ a: 1, b: [true, 'x'] }),
        3,
      ];
      try {
        await sql.unsafe(text, values() as postgres.ParameterOrJSON<never>[], { prepare: true });
        await sql.unsafe(text, values() as postgres.ParameterOrJSON<never>[], { prepare: true });
        await migrate();
        await sql.unsafe(text, values() as postgres.ParameterOrJSON<never>[], { prepare: true });
        expect(await stored(3)).toEqual(WANTED);
      } finally {
        await sql.end({ timeout: 5 });
      }
    });

    it('a reserved connection, after 26000', async () => {
      const sql = await pool();
      const reserved = await sql.reserve();
      try {
        await write(reserved, 4);
        await write(reserved, 4);
        await reserved`deallocate all`;
        await write(reserved, 4);
        expect(await stored(4)).toEqual(WANTED);
      } finally {
        reserved.release();
        await sql.end({ timeout: 5 });
      }
    });

    it('a cursor reads the rows its values select, after 26000', async () => {
      const sql = await pool();
      try {
        await admin("update flips set flag = true, raw = '\\x6162' where id in (5, 6)");
        const read = async () => {
          const ids: number[] = [];
          for await (const rows of sql`select id from flips
            where flag = ${true} and raw = ${Buffer.from('ab')} and id between 5 and 7
            order by id`.cursor(1)) {
            ids.push(...rows.map((row) => row.id as number));
          }
          return ids;
        };
        expect(await read()).toEqual([5, 6]);
        await sql`deallocate all`;
        expect(await read()).toEqual([5, 6]);
      } finally {
        await sql.end({ timeout: 5 });
      }
    });

    it.each([
      ['a transaction', (sql: postgres.Sql, id: number) => sql.begin((tx) => write(tx, id))],
      [
        'a savepoint',
        (sql: postgres.Sql, id: number) =>
          sql.begin((tx) => tx.savepoint((inner) => write(inner, id))),
      ],
    ] as const)('%s fails once without writing, then writes the values', async (name, run) => {
      const id = name === 'a transaction' ? 8 : 9;
      const sql = await pool();
      try {
        await run(sql, id);
        await run(sql, id);
        await admin(`update flips set flag = false, raw = null, doc = null where id = ${id}`);
        await migrate();
        const failure = await run(sql, id).catch((error: unknown) => error);
        expect(sqlStateOf(failure)).toBe('0A000');
        expect((await stored(id))?.flag).toBe(false);
        await run(sql, id);
        expect(await stored(id)).toEqual(WANTED);
      } finally {
        await sql.end({ timeout: 5 });
      }
    });
  },
);
