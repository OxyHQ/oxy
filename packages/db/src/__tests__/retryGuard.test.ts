import postgres from 'postgres';
import { guardRetriedParameters } from '../retryGuard';
import { POSTGRES_JS_4 } from './support/postgresMajor';

/** The two tests below read postgres.js 3.x's `Query`; 4.x has its own getter and needs no guard. */
const on3 = POSTGRES_JS_4 ? it.skip : it;

/** A client whose `unsafe` builds instances of `Query`, never run. */
function clientOf(Query: new () => object): postgres.Sql {
  return { options: { shared: {} }, unsafe: () => new Query() } as unknown as postgres.Sql;
}

describe('guardRetriedParameters', () => {
  on3('guards postgres.js 3.x’s Query once, whichever client asks', async () => {
    const first = postgres('postgres://app@db.example.internal:5432/app');
    const second = postgres('postgres://app@db.example.internal:5432/other');
    // 'installed' unless another file in this process (bun test) already did.
    expect(['installed', 'already-installed']).toContain(guardRetriedParameters(first));
    expect(guardRetriedParameters(second)).toBe('already-installed');
    expect(guardRetriedParameters(first)).toBe('already-installed');
    await Promise.all([first.end({ timeout: 0 }), second.end({ timeout: 0 })]);
  });

  on3('hands out copies, so serialising in place never reaches the stored values', () => {
    const sql = postgres('postgres://app@db.example.internal:5432/app');
    guardRetriedParameters(sql);
    const query = sql.unsafe('select $1') as unknown as { parameters?: unknown[] };
    expect(query.parameters).toBeUndefined();
    query.parameters = query.parameters || [true];
    const bound = query.parameters as unknown[];
    bound[0] = 't'; // what Bind does
    expect(query.parameters).toEqual([true]);
    query.parameters = query.parameters || ['never used'];
    expect(query.parameters).toEqual([true]);
    void sql.end({ timeout: 0 });
  });

  it('leaves a Query that already defines parameters alone (postgres.js 4.x)', () => {
    class Query4 {
      get parameters() {
        return ['own'];
      }
      describe() {}
      cursor() {}
      simple() {}
      handle() {}
    }
    expect(guardRetriedParameters(clientOf(Query4))).toBe('not-applicable');
    expect(new Query4().parameters).toEqual(['own']);
    expect(guardRetriedParameters(clientOf(Query4))).toBe('not-applicable');
  });

  (POSTGRES_JS_4 ? it : it.skip)('is a no-op on a real postgres.js 4.x client', () => {
    const sql = postgres('postgres://app@db.example.internal:5432/app');
    expect(guardRetriedParameters(sql)).toBe('not-applicable');
    void sql.end({ timeout: 0 });
  });

  it('handles a stand-in whose unsafe throws or rejects', async () => {
    const throws = {
      unsafe: () => {
        throw new Error('no');
      },
    } as unknown as postgres.Sql;
    expect(guardRetriedParameters(throws)).toBe('not-applicable');
    const rejects = {
      options: { shared: {} },
      unsafe: () => Promise.reject(new Error('no')),
    } as unknown as postgres.Sql;
    expect(guardRetriedParameters(rejects)).toBe('not-applicable');
    await new Promise((resolve) => setImmediate(resolve)); // no unhandled rejection
  });

  it('never probes a client postgres.js did not build', () => {
    const unsafe = jest.fn();
    expect(guardRetriedParameters({ unsafe } as unknown as postgres.Sql)).toBe('not-applicable');
    expect(unsafe).not.toHaveBeenCalled();
  });

  it('leaves anything that is not a 3.x Query alone', () => {
    class Other {}
    expect(guardRetriedParameters(clientOf(Other))).toBe('not-applicable');
    expect(Object.getOwnPropertyDescriptor(Other.prototype, 'parameters')).toBeUndefined();
  });
});
