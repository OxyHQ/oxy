import { createDatabase } from '../database';
import {
  DEFAULT_MAX_PREPARED_STATEMENTS,
  assertPreparedStatementsAllowed,
  createStatementBudget,
  preparingClient,
} from '../prepared';
import postgres from 'postgres';
import { POSTGRES_JS_4 } from './support/postgresMajor';

const DIRECT = 'postgres://app:secret@db.example.internal:5432/app?sslmode=require';

describe('assertPreparedStatementsAllowed, on what postgres.js resolved', () => {
  const saved = { PGPORT: process.env.PGPORT, PGPREPARE: process.env.PGPREPARE };
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  /** A pool postgres.js has resolved but never connected. */
  function check(url: string, options: postgres.Options<Record<string, never>> = {}): () => void {
    return () => {
      const client = postgres(url, options);
      try {
        assertPreparedStatementsAllowed(client);
      } finally {
        void client.end({ timeout: 0 });
      }
    };
  }

  /** What a direct connection gets: allowed on 3.x, refused outright on 4.x (future work). */
  function expectAllowed(run: () => void): void {
    if (POSTGRES_JS_4) expect(run).toThrow(/not supported on postgres\.js 4/);
    else expect(run).not.toThrow();
  }

  it('allows a direct connection', () => {
    expectAllowed(check(DIRECT));
    expectAllowed(check('postgres://db.example.internal/app'));
  });

  (POSTGRES_JS_4 ? it : it.skip)(
    'refuses preparedStatements on postgres.js 4.x, saying why',
    () => {
      expect(check(DIRECT)).toThrow(/not supported on postgres\.js 4\.x yet/);
      expect(() =>
        createDatabase({ databaseUrl: DIRECT, schema: {}, preparedStatements: true }),
      ).toThrow(/not supported on postgres\.js 4\.x yet/);
    },
  );

  it.each([
    ['the URL', 'postgres://app:secret@db.example.internal:6432/app', {}],
    ['a multi-host URL', 'postgres://app@a.internal:5432,b.internal:6432/app', {}],
    ["Supavisor's port", 'postgresql://app@pooler.example.com:6543/app', {}],
    ['the port option, over the URL', DIRECT, { port: 6432 }],
    ["host: 'h:6432', over the URL", DIRECT, { host: 'db.example.internal:6432' }],
  ] as const)('refuses a pooler port given by %s', (_how, url, options) => {
    expect(check(url, options)).toThrow(/connection pooler/);
  });

  it('refuses a pooler port given by PGPORT when nothing else names one', () => {
    process.env.PGPORT = '6432';
    expect(check('postgres://app@db.example.internal/app')).toThrow(/port 6432/);
    expectAllowed(check(DIRECT));
  });

  it.each([
    ['prepare: false', DIRECT, { prepare: false }],
    ['no_prepare', DIRECT, { no_prepare: true } as postgres.Options<Record<string, never>>],
    ['?prepare=false', `${DIRECT}&prepare=false`, {}],
  ] as const)('refuses a pool that does not prepare: %s', (_how, url, options) => {
    expect(check(url, options)).toThrow(/turning preparing off/);
  });

  it('refuses PGPREPARE=false, which postgres.js keeps as a string', () => {
    process.env.PGPREPARE = 'false';
    expect(check(DIRECT)).toThrow(/turning preparing off/);
  });

  it('never echoes the connection string', () => {
    let message = '';
    try {
      check('postgres://app:hunter2@db.example.internal:6432/app')();
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('6432');
    expect(message).not.toContain('hunter2');
    expect(message).not.toContain('db.example.internal');
  });
});

describe('createDatabase({ preparedStatements }) refusals', () => {
  it('refuses a pooler port before opening anything', () => {
    expect(() =>
      createDatabase({
        databaseUrl: 'postgres://app@db.example.internal:6432/app',
        schema: {},
        preparedStatements: true,
      }),
    ).toThrow(/connection pooler/);
  });

  it('refuses bun-sql, whose prepared statements double-encode jsonb', () => {
    expect(() =>
      createDatabase({
        databaseUrl: DIRECT,
        schema: {},
        driver: 'bun-sql',
        // An untyped caller: the type already forbids `true`.
        preparedStatements: true as unknown as false,
      }),
    ).toThrow(/refuses preparedStatements/);
  });

  it('rejects a non-positive bound', () => {
    expect(() =>
      createDatabase({ databaseUrl: DIRECT, schema: {}, preparedStatements: { maxStatements: 0 } }),
    ).toThrow(/maxStatements/);
  });

  (POSTGRES_JS_4 ? it.skip : it)('keeps the pool itself as db.$client', async () => {
    const { db, client } = createDatabase({
      databaseUrl: DIRECT,
      schema: {},
      preparedStatements: true,
    });
    expect(db.$client).toBe(client);
    await client.end({ timeout: 0 });
  });
});

describe('createStatementBudget', () => {
  it('defaults to DEFAULT_MAX_PREPARED_STATEMENTS', () => {
    expect(createStatementBudget().maxStatements).toBe(DEFAULT_MAX_PREPARED_STATEMENTS);
  });

  it('admits a statement the second time it is met, up to maxStatements, and reports once', () => {
    const reached: number[] = [];
    const budget = createStatementBudget({
      maxStatements: 2,
      onLimitReached: (n) => reached.push(n),
    });
    const twice = (query: string, params: unknown[]) => [
      budget.admit(query, params),
      budget.admit(query, params),
    ];
    expect(twice('select $1', ['a'])).toEqual([false, true]);
    expect(twice('select $1, $2', ['a', 'b'])).toEqual([false, true]);
    expect(twice('select $1, $2, $3', ['a', 'b', 'c'])).toEqual([false, false]);
    expect(budget.admit('select $1', ['other value'])).toBe(true);
    expect(budget.admitted).toBe(2);
    expect(reached).toEqual([2]);
  });

  it('never spends its bound on statements met once', () => {
    const budget = createStatementBudget({ maxStatements: 2 });
    for (let one = 0; one < 100; one += 1) {
      expect(budget.admit(`select $1 /* ${one} */`, ['a'])).toBe(false);
    }
    expect(budget.admitted).toBe(0);
    expect(budget.admit('select $1', ['a'])).toBe(false);
    expect(budget.admit('select $1', ['a'])).toBe(true);
  });

  it('counts the parameter types postgres.js names statements by as separate statements', () => {
    const budget = createStatementBudget({ maxStatements: 100 });
    const shapes = [
      [null],
      ['text'],
      [1],
      [true],
      [new Date()],
      [Buffer.from('x')],
      [1n],
      [['a']],
      [[true]],
    ];
    for (const params of shapes) {
      budget.admit('select $1', params);
      budget.admit('select $1', params);
    }
    // A string, a number and null are all untyped to postgres.js: one statement.
    expect(budget.admitted).toBe(shapes.length - 2);
  });
});

describe('preparingClient', () => {
  type Call = [string, unknown[] | undefined, Record<string, unknown> | undefined];

  /** A stand-in pool that records what each `unsafe` was asked. */
  function fakePool() {
    const calls: Call[] = [];
    const scope = (name: string) => {
      const sql = (() => undefined) as unknown as Record<string, unknown>;
      sql.unsafe = (...args: unknown[]) => {
        calls.push([
          `${name}:${String(args[0])}`,
          args[1] as unknown[],
          args[2] as Record<string, unknown>,
        ]);
        return args.length;
      };
      sql.savepoint = (callback: (inner: unknown) => unknown) =>
        callback(scope(`${name}/savepoint`));
      return sql;
    };
    const pool = scope('pool');
    pool.begin = (...args: unknown[]) =>
      (args[args.length - 1] as (inner: unknown) => unknown)(scope('tx'));
    pool.options = { parsers: {} };
    return { pool: pool as unknown as postgres.Sql, calls };
  }

  it('prepares what drizzle sends unprepared, in the pool, a transaction and a savepoint', async () => {
    const { pool, calls } = fakePool();
    const budget = createStatementBudget();
    budget.admit('select $1', ['a']); // met once already: the next is admitted
    const view = preparingClient(pool, budget);
    view.unsafe('select $1', ['a'], { prepare: false });
    await view.begin(async (tx) => {
      tx.unsafe('select $1', ['b'], { prepare: false });
      await tx.savepoint(async (inner) => {
        inner.unsafe('select $1', ['c'], { prepare: false });
      });
    });
    expect(calls.map(([name, , options]) => [name, options?.prepare])).toEqual([
      ['pool:select $1', true],
      ['tx:select $1', true],
      ['tx/savepoint:select $1', true],
    ]);
    expect(calls.every(([, , options]) => typeof options?.onexecute === 'function')).toBe(true);
  });

  it('passes everything else through exactly as asked', () => {
    const { pool, calls } = fakePool();
    const budget = createStatementBudget({ maxStatements: 1 });
    budget.admit('select $1', ['a']);
    budget.admit('select $1, $2', ['a', 'b']);
    const view = preparingClient(pool, budget);
    expect(view.unsafe('begin')).toBe(1);
    expect(view.unsafe('select 1', [])).toBe(2);
    view.unsafe('select $1', ['a'], { prepare: true });
    view.unsafe('select $1', ['a'], { simple: false } as postgres.UnsafeQueryOptions);
    view.unsafe('select $1', ['a'], { prepare: false }); // met again: admitted, the one statement
    view.unsafe('select $1, $2', ['a', 'b'], { prepare: false }); // over the bound
    expect(calls.map(([, params, options]) => [params, options])).toEqual([
      [undefined, undefined],
      [[], undefined],
      [['a'], { prepare: true }],
      [['a'], { simple: false }],
      [['a'], { prepare: true, onexecute: expect.any(Function) }],
      [['a', 'b'], { prepare: false }],
    ]);
  });

  it('reads the pool’s unsafe at call time, so instrumentation on the pool still sees every query', () => {
    const { pool } = fakePool();
    const view = preparingClient(pool, createStatementBudget());
    const seen: string[] = [];
    const original = pool.unsafe;
    (pool as unknown as { unsafe: unknown }).unsafe = (...args: Parameters<typeof original>) => {
      seen.push(String(args[0]));
      return original(...args);
    };
    view.unsafe('select $1', ['a'], { prepare: false }); // met once: unprepared
    view.unsafe('select $1', ['a'], { prepare: false }); // admitted: prepared
    expect(seen).toEqual(['select $1', 'select $1']);
  });
});
