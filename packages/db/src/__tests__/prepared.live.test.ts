/**
 * `createDatabase({ preparedStatements })`, asked of a live server through a
 * wire proxy that reads the protocol the client sends.
 *
 * What it proves, each against the same handle without the option:
 *
 * - a warm parameterised drizzle query costs ONE round trip instead of two
 *   (counted as the Flush and Sync messages the client sends), in the pool and
 *   inside a transaction and a savepoint;
 * - every column type an Oxy schema uses reads back byte for byte the same,
 *   and is stored byte for byte the same on the server;
 * - the server still plans every run for its own values (no generic plan);
 * - no query is pipelined behind another on a connection;
 * - the statement bound holds on the server;
 * - after a migration changes a statement's result type, a query outside a
 *   transaction still answers, and one inside fails once and then recovers;
 * - `statement_timeout` still cancels a prepared statement.
 *
 * Skipped without `OXYDB_TEST_ADMIN_URL`; postgres.js only (`bun-sql` refuses
 * the option, tested in `prepared.test.ts`).
 */

import net from 'node:net';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  doublePrecision,
  integer,
  interval,
  json,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { bytea } from '../columns';
import { createDatabase } from '../database';
import { sqlStateOf } from '../pgErrors';
import type { PreparedStatementsSetting } from '../prepared';
import { createTestDatabase, dropTestDatabase } from '../testing';
import { TEST_DRIVER, openLiveClient } from './support/liveDriver';
import { POSTGRES_JS_4 } from './support/postgresMajor';

const ADMIN_URL = process.env.OXYDB_TEST_ADMIN_URL;
// postgres.js 3.x only: preparedStatements and the retry guard are not supported on 4.x (yet).
const describeLive =
  ADMIN_URL && TEST_DRIVER === 'postgres-js' && !POSTGRES_JS_4 ? describe : describe.skip;

const mood = pgEnum('mood', ['calm', 'busy', 'odd value']);

const things = pgTable('things', {
  id: text().primaryKey(),
  doc: jsonb(),
  legacyDoc: json(),
  tags: text().array(),
  scores: integer().array(),
  counter: bigint({ mode: 'number' }),
  big: bigint({ mode: 'bigint' }),
  amount: numeric({ precision: 20, scale: 6 }),
  at: timestamp({ withTimezone: true, mode: 'date' }),
  atText: timestamp({ withTimezone: true, mode: 'string' }),
  day: date(),
  feeling: mood(),
  feelings: mood().array(),
  flag: boolean(),
  ref: uuid(),
  raw: bytea(),
  gap: interval(),
  ratio: doublePrecision(),
});

const flips = pgTable('flips', {
  id: integer().primaryKey(),
  flag: boolean(),
  raw: bytea(),
  day: date(),
  tags: text().array(),
});

const DDL = `
  create type mood as enum ('calm', 'busy', 'odd value');
  create table things (
    id text primary key, doc jsonb, legacy_doc json, tags text[], scores integer[],
    counter bigint, big bigint, amount numeric(20, 6), at timestamptz, at_text timestamptz,
    day date, feeling mood, feelings mood[], flag boolean, ref uuid, raw bytea,
    gap interval, ratio double precision
  );
  create table plain (id integer primary key, name text);
  insert into plain select g, 'name ' || g from generate_series(1, 50) g;
  create table flips (id integer primary key, flag boolean, raw bytea, day date, tags text[]);
  insert into flips values (1, false, '\\x00', '2000-01-01', '{}'), (2, false, '\\x00', '2000-01-01', '{}');
`;

/** One row of every shape, the awkward values included. */
const VALUES = {
  doc: { a: 1, nested: { list: [1, 'x', null, true] }, text: 'ñ 😀 "q" \\ \n', n: 1.5e-7 },
  legacyDoc: { keep: 'key order', b: 2, a: 1 },
  tags: ['a', 'b,c', 'd"e', '', 'NULL'],
  scores: [1, -2, 2147483647],
  counter: 9007199254740991,
  big: 9223372036854775807n,
  amount: '12345678901234.123456',
  at: new Date('2026-11-30T23:59:59.123Z'),
  atText: '2026-11-30 23:59:59.123456+00',
  day: '2026-02-28',
  feeling: 'odd value' as const,
  feelings: ['calm', 'odd value'] as ('calm' | 'busy' | 'odd value')[],
  flag: false,
  ref: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
  raw: Buffer.from([0, 1, 2, 254, 255]),
  gap: '1 day 02:03:04.5',
  ratio: 0.1 + 0.2,
};

/** The frontend messages a client sent, and how many Syncs the server has not yet answered. */
interface Wire {
  readonly port: number;
  /** Frontend message types since the last {@link Wire.reset}, in order. */
  readonly sent: string[];
  /** The most Syncs ever outstanding at once since the last reset. */
  maxOutstanding: number;
  reset(): void;
  /** Round trips: each simple Query, Flush or Sync is one wait for the server. */
  roundTrips(): number;
  close(): Promise<void>;
}

/** A TCP proxy in front of `target` that reads the protocol frames in both directions. */
async function wireProxy(target: URL): Promise<Wire> {
  const sockets = new Set<net.Socket>();
  const wire: Wire = {
    port: 0,
    sent: [],
    maxOutstanding: 0,
    reset() {
      this.sent.length = 0;
      this.maxOutstanding = 0;
    },
    roundTrips() {
      return this.sent.filter((type) => type === 'Q' || type === 'H' || type === 'S').length;
    },
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
  /** Split a byte stream into protocol messages; the first frontend message has no type byte. */
  const framer = (untypedFirst: boolean, onMessage: (type: string) => void) => {
    let buffer = Buffer.alloc(0);
    let untyped = untypedFirst;
    return (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const headerLength = untyped ? 4 : 5;
        if (buffer.length < headerLength) return;
        const length = untyped ? buffer.readUInt32BE(0) : buffer.readUInt32BE(1) + 1;
        if (buffer.length < length) return;
        onMessage(untyped ? '' : String.fromCharCode(buffer[0] as number));
        buffer = buffer.subarray(length);
        untyped = false;
      }
    };
  };
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(target.port), target.hostname);
    sockets.add(client).add(upstream);
    let outstanding = 0;
    const fromClient = framer(true, (type) => {
      if (type === '') return;
      wire.sent.push(type);
      if (type === 'S') {
        outstanding += 1;
        wire.maxOutstanding = Math.max(wire.maxOutstanding, outstanding);
      }
    });
    const fromServer = framer(false, (type) => {
      if (type === 'Z' && outstanding > 0) outstanding -= 1;
    });
    client.on('data', (chunk: Buffer) => {
      fromClient(chunk);
      upstream.write(chunk);
    });
    upstream.on('data', (chunk: Buffer) => {
      fromServer(chunk);
      client.write(chunk);
    });
    const end = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('close', end).on('error', end);
    upstream.on('close', end).on('error', end);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return Object.assign(wire, { port: (server.address() as net.AddressInfo).port });
}

function viaProxy(databaseUrl: string, wire: Wire): string {
  const url = new URL(databaseUrl);
  url.hostname = '127.0.0.1';
  url.port = String(wire.port);
  return url.toString();
}

/** A stable text form of what drizzle hands back: bytes as hex, bigint and Date tagged. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === 'bigint') return `bigint:${item}`;
    if (item instanceof Uint8Array) return `bytes:${Buffer.from(item).toString('hex')}`;
    if (
      item !== null &&
      typeof item === 'object' &&
      'type' in item &&
      (item as { type: unknown }).type === 'Buffer'
    ) {
      return `bytes:${Buffer.from((item as unknown as { data: number[] }).data).toString('hex')}`;
    }
    return item;
  });
}

describeLive('createDatabase({ preparedStatements }) (live Postgres)', () => {
  let url = '';
  let wire: Wire;

  function open(preparedStatements: PreparedStatementsSetting, statementTimeoutMs?: number) {
    return createDatabase({
      databaseUrl: viaProxy(url, wire),
      schema: { things, mood },
      preparedStatements,
      ...(statementTimeoutMs ? { statementTimeoutMs } : {}),
      client: { max: 1, onnotice: () => undefined },
    });
  }

  async function server<TRow extends Record<string, unknown>>(query: string): Promise<TRow[]> {
    const reader = openLiveClient(url, 'postgres-js');
    try {
      return await reader.query<TRow>(query);
    } finally {
      await reader.close();
    }
  }

  beforeAll(async () => {
    url = await createTestDatabase({
      adminUrl: ADMIN_URL,
      driver: 'postgres-js',
      migrate: async (databaseUrl) => {
        const admin = openLiveClient(databaseUrl, 'postgres-js');
        try {
          await admin.exec(DDL);
        } finally {
          await admin.close();
        }
      },
    });
    wire = await wireProxy(new URL(url));
  }, 60_000);

  afterAll(async () => {
    await wire?.close();
    if (url) await dropTestDatabase(url, { driver: 'postgres-js' });
  }, 60_000);

  it('a warm parameterised query is one round trip instead of two, in the pool and in a transaction', async () => {
    const counts: Record<string, number[]> = {};
    for (const prepared of [false, true]) {
      const { db, client } = open(prepared);
      try {
        const read = (id: number) =>
          db.execute(sql`select id, name from plain where id = ${id} and name like ${'name%'}`);
        const perStep: number[] = [];
        for (const step of [
          () => read(2),
          () => db.transaction((tx) => tx.execute(sql`select name from plain where id = ${3}`)),
          () =>
            db.transaction((tx) =>
              tx.transaction((inner) => inner.execute(sql`select name from plain where id = ${4}`)),
            ),
        ]) {
          // Warm: met twice, the statement is admitted and prepared on this connection.
          await step();
          await step();
          wire.reset();
          await step();
          perStep.push(wire.roundTrips());
        }
        counts[String(prepared)] = perStep;
      } finally {
        await client.end({ timeout: 5 });
      }
    }
    // [query, BEGIN + query + COMMIT, BEGIN + SAVEPOINT + query + COMMIT]
    expect(counts).toEqual({ false: [2, 4, 5], true: [1, 3, 4] });
  });

  it('reads and stores every column type byte for byte as the unprepared handle does', async () => {
    const results: Record<string, string> = {};
    for (const [name, prepared] of [
      ['unprepared', false],
      ['prepared', true],
    ] as const) {
      const { db, client } = open(prepared);
      try {
        const id = `${name}-1`;
        await db.insert(things).values({ id, ...VALUES });
        await db.insert(things).values({ id: `${name}-2`, ...VALUES });
        const reads: unknown[] = [];
        // Seven runs: past the five after which the server may pick a generic plan.
        for (let run = 0; run < 7; run += 1) {
          reads.push(await db.select().from(things).where(eq(things.id, id)));
          reads.push(
            await db
              .select({ doc: things.doc, big: things.big, feelings: things.feelings })
              .from(things)
              .where(inArray(things.id, [id, `${name}-2`]))
              .orderBy(things.id),
          );
          reads.push(await db.query.things.findFirst({ where: eq(things.id, id) }));
          reads.push(
            await db.execute(
              sql`select doc, raw, at, big, feelings from things where id = ${id} and flag = ${false}`,
            ),
          );
        }
        // Every run of a statement reads the same as its first.
        for (let index = 4; index < reads.length; index += 1) {
          expect(canonical(reads[index])).toBe(canonical(reads[index % 4]));
        }
        results[name] = canonical(reads.slice(0, 4)).split(`${name}-`).join('X-');
      } finally {
        await client.end({ timeout: 5 });
      }
    }
    expect(results.prepared).toBe(results.unprepared);

    const stored = await server<{ id: string; row: string; doc_type: string }>(
      "select id, (to_jsonb(t) - 'id')::text as row, jsonb_typeof(doc) as doc_type from things t order by id",
    );
    const byId = Object.fromEntries(stored.map((row) => [row.id, row.row]));
    expect(byId['prepared-1']).toBe(byId['unprepared-1']);
    expect(stored.every((row) => row.doc_type === 'object')).toBe(true);
    expect(canonical(results.prepared)).toContain('odd value');
  });

  it('prepares the statements on the server, and plans every run for its own values', async () => {
    const { db, client } = open(true);
    try {
      for (let run = 0; run < 9; run += 1) {
        await db.execute(sql`select name from plain where id = ${run + 1}`);
      }
      const [mode] = await client`show plan_cache_mode`;
      expect(mode?.plan_cache_mode).toBe('force_custom_plan');
      const statements = await client<{ generic_plans: string; custom_plans: string }[]>`
        select generic_plans, custom_plans from pg_prepared_statements
        where statement = 'select name from plain where id = $1'`;
      expect(statements).toHaveLength(1);
      expect(Number(statements[0]?.generic_plans)).toBe(0);
      // Nine runs: the first unprepared (a statement is admitted when met again), eight prepared.
      expect(Number(statements[0]?.custom_plans)).toBe(8);
    } finally {
      await client.end({ timeout: 5 });
    }
  });

  // postgres.js prepares its own tagged-template queries (its type lookup at
  // connect, these probes) whatever the option says, so only this suite's
  // statements are counted.
  it('prepares nothing without the option', async () => {
    const { db, client } = open(false);
    try {
      await db.execute(sql`select name from plain where id = ${1}`);
      await db.execute(sql`select name from plain where id = ${1}`);
      const [count] =
        await client`select count(*)::int as n from pg_prepared_statements where statement ~ '^select [a-z]+ from plain'`;
      expect(count?.n).toBe(0);
      const [mode] = await client`show plan_cache_mode`;
      expect(mode?.plan_cache_mode).toBe('auto');
    } finally {
      await client.end({ timeout: 5 });
    }
  });

  it('never pipelines a query behind another on one connection', async () => {
    const { db, client } = open(true);
    try {
      const read = (id: number) => db.execute(sql`select pg_sleep(0.05), ${id}::int as id`);
      await read(0); // warm: admitted on the second run, prepared by it
      await read(0);
      wire.reset();
      const rows = await Promise.all([1, 2, 3, 4].map(read));
      expect(rows.map((row) => row[0]?.id)).toEqual([1, 2, 3, 4]);
      expect(wire.maxOutstanding).toBe(1);
    } finally {
      await client.end({ timeout: 5 });
    }
  });

  it('prepares at most maxStatements distinct statements, and runs the rest unprepared', async () => {
    const limits: number[] = [];
    const { db, client } = open({ maxStatements: 2, onLimitReached: (max) => limits.push(max) });
    try {
      for (let run = 0; run < 2; run += 1) {
        // An `in` list of each length is its own statement.
        for (const ids of [[1], [1, 2], [1, 2, 3], [1, 2, 3, 4]]) {
          const list = sql.join(
            ids.map((id) => sql`${id}`),
            sql`, `,
          );
          const rows = await db.execute(
            sql`select id from plain where id in (${list}) order by id`,
          );
          expect(rows.map((row) => row.id)).toEqual(ids);
        }
      }
      const [count] =
        await client`select count(*)::int as n from pg_prepared_statements where statement ~ '^select [a-z]+ from plain'`;
      expect(count?.n).toBe(2);
      expect(limits).toEqual([2]);
    } finally {
      await client.end({ timeout: 5 });
    }
  });

  it('after a migration changes a result type: answers outside a transaction, fails once inside one, then recovers', async () => {
    const { db: prepared, client: preparedClient } = open(true);
    const { db: unprepared, client: unpreparedClient } = open(false);
    const admin = openLiveClient(url, 'postgres-js');
    try {
      await admin.exec(
        "create table moving (id integer primary key, v text); insert into moving values (1, 'one')",
      );
      const selectAll = (db: typeof prepared, id: number) =>
        db.execute(sql`select * from moving where id = ${id}`);
      const inTransaction = (db: typeof prepared, id: number) =>
        db.transaction((tx) => tx.execute(sql`select * from moving where id = ${id} and true`));
      for (const db of [prepared, unprepared]) {
        for (let run = 0; run < 2; run += 1) {
          await selectAll(db, 1);
          await inTransaction(db, 1);
        }
      }

      await admin.exec('alter table moving add column extra integer');

      // Outside a transaction postgres.js re-prepares and the query answers.
      expect(await selectAll(prepared, 1)).toEqual([{ id: 1, v: 'one', extra: null }]);
      // Inside one the first error aborted it: it fails once, with 0A000.
      const failure = await inTransaction(prepared, 1).catch((error: unknown) => error);
      expect(sqlStateOf(failure)).toBe('0A000');
      // The next transaction prepares the statement afresh.
      expect(await inTransaction(prepared, 1)).toEqual([{ id: 1, v: 'one', extra: null }]);
      // Unprepared, both answer straight away.
      expect(await selectAll(unprepared, 1)).toEqual([{ id: 1, v: 'one', extra: null }]);
      expect(await inTransaction(unprepared, 1)).toEqual([{ id: 1, v: 'one', extra: null }]);
    } finally {
      await admin.close();
      await preparedClient.end({ timeout: 5 });
      await unpreparedClient.end({ timeout: 5 });
    }
  });

  // postgres.js 3.4.x re-binds the ALREADY serialised parameters when it
  // retries a prepared statement the server refused (0A000, 26000): `true`
  // would be stored as `false` and bytes as the hex of their hex. The guard
  // every client gets (`retryGuard.ts`) must cover the prepared view too.
  describe('values bound by an automatic retry', () => {
    type Flips = { flag: boolean; raw: string; day: string; tags: string };
    const stored = async (id: number) =>
      (
        await server<Flips>(
          `select flag, raw::text as raw, day::text as day, tags::text as tags from flips where id = ${id}`,
        )
      )[0];
    const reset = () =>
      server("update flips set flag = false, raw = '\\x00', day = '2000-01-01', tags = '{}'");
    const WANTED: Flips = { flag: true, raw: '\\x6162', day: '2026-11-30', tags: '{a,"b c"}' };

    it('after a migration changes the result type (0A000): outside a transaction, and inside one', async () => {
      const { db, client } = open(true);
      const admin = openLiveClient(url, 'postgres-js');
      try {
        const write = (executor: Pick<typeof db, 'execute'>, id: number) =>
          executor.execute(
            sql`update flips set flag = ${true}, raw = ${Buffer.from('ab')}, day = ${'2026-11-30'}::date,
              tags = ${sql.param(['a', 'b c'])} where id = ${id} returning *`,
          );
        for (let run = 0; run < 2; run += 1) {
          await write(db, 1);
          await db.transaction((tx) => write(tx, 2));
        }
        await reset();

        await admin.exec('alter table flips add column extra_one integer');
        await write(db, 1); // refused as 0A000, retried by postgres.js, answers
        expect(await stored(1)).toEqual(WANTED);

        await admin.exec('alter table flips add column extra_two integer');
        const failure = await db.transaction((tx) => write(tx, 2)).catch((error: unknown) => error);
        expect(sqlStateOf(failure)).toBe('0A000');
        expect((await stored(2))?.flag).toBe(false); // nothing written
        await db.transaction((tx) => write(tx, 2));
        expect(await stored(2)).toEqual(WANTED);
      } finally {
        await admin.close();
        await client.end({ timeout: 5 });
        await admin.close().catch(() => undefined);
      }
    });

    it('after the statement is gone from the server (26000), through the query builder', async () => {
      const { db, client } = open(true);
      try {
        const write = () =>
          db
            .update(flips)
            .set({ flag: true, raw: Buffer.from('ab'), day: '2026-11-30', tags: ['a', 'b c'] })
            .where(eq(flips.id, 1));
        await write();
        await write();
        await reset();
        await client`deallocate all`; // the pool's one connection forgets its statements
        await write(); // refused as 26000, retried by postgres.js
        expect(await stored(1)).toEqual(WANTED);
        expect(await db.select({ id: flips.id }).from(flips).where(eq(flips.flag, true))).toEqual([
          { id: 1 },
        ]);
      } finally {
        await client.end({ timeout: 5 });
      }
    });
  });

  it('statement_timeout still cancels a prepared statement', async () => {
    const { db, client } = open(true, 200);
    try {
      await db.execute(sql`select pg_sleep(${0.01})`);
      const failure = await db.execute(sql`select pg_sleep(${2})`).catch((error: unknown) => error);
      expect(sqlStateOf(failure)).toBe('57014');
      expect(await db.execute(sql`select ${1}::int as one`)).toEqual([{ one: 1 }]);
    } finally {
      await client.end({ timeout: 5 });
    }
  });
});
