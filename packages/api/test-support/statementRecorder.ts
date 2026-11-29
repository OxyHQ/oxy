/**
 * Per-request database statement accounting for tests.
 *
 * Counts the statements a block of code issues through the pool `getDb()`
 * wraps, and how many of them ran one after another. The second number is the
 * one a remote database charges for: every SERIAL round trip costs the network
 * latency between the API task and the primary (0.64 ms more per statement
 * after the 2026-11-28 move to PlanetScale), while statements issued together
 * (`Promise.all`) overlap and cost it once.
 *
 * How it attaches: drizzle issues every statement through `client.unsafe(text,
 * params)` on the postgres.js handle it was built with, looked up at call time,
 * so patching that object's `unsafe` in place reaches every query-builder and
 * `db.execute` statement. A query is timed from its first `then` (the moment
 * postgres.js sends it) to its settlement. `begin` hands out a scoped handle per
 * transaction, which is patched the same way before the callback sees it.
 *
 * Test-only. Production statement metrics are a separate decision.
 */

import { performance } from 'node:perf_hooks';
import { getDb } from '../src/config/postgres';

export interface RecordedStatement {
  readonly text: string;
  readonly startedAt: number;
  endedAt: number;
}

export interface StatementRecording {
  readonly statements: RecordedStatement[];
}

let current: StatementRecording | null = null;
const PATCHED = Symbol.for('oxy.test.statementRecorder');

type Unsafe = (text: string, ...rest: unknown[]) => PromiseLike<unknown>;
interface PatchableSql {
  unsafe: Unsafe;
  begin?: (...args: unknown[]) => Promise<unknown>;
  [PATCHED]?: true;
}

function patch(sql: PatchableSql): void {
  if (sql[PATCHED]) return;
  sql[PATCHED] = true;
  const unsafe = sql.unsafe;
  sql.unsafe = function patchedUnsafe(this: unknown, text: string, ...rest: unknown[]) {
    const query = Reflect.apply(unsafe, this, [text, ...rest]) as PromiseLike<unknown> & {
      then: PromiseLike<unknown>['then'];
    };
    const recording = current;
    if (!recording) return query;
    const then = query.then;
    let started = false;
    // biome-ignore lint/suspicious/noThenProperty: the query IS a thenable; timing its `then` is the point
    query.then = function patchedThen(this: unknown, ...handlers: unknown[]) {
      if (!started) {
        started = true;
        const entry: RecordedStatement = { text, startedAt: performance.now(), endedAt: NaN };
        recording.statements.push(entry);
        const settle = () => {
          entry.endedAt = performance.now();
        };
        Reflect.apply(then, query, [settle, settle]);
      }
      return Reflect.apply(then, this, handlers);
    } as typeof query.then;
    return query;
  };
  const begin = sql.begin;
  if (typeof begin === 'function') {
    sql.begin = function patchedBegin(this: unknown, ...args: unknown[]) {
      const last = args.length - 1;
      const callback = args[last];
      if (typeof callback === 'function') {
        args[last] = (scoped: PatchableSql) => {
          patch(scoped);
          return callback(scoped);
        };
      }
      return Reflect.apply(begin, this, args);
    };
  }
}

/** Patch the live pool. Call after `connectPostgres()`. */
export function installStatementRecorder(): void {
  patch((getDb() as unknown as { $client: PatchableSql }).$client);
}

/** Run `work`, returning what it returned and every statement it issued. */
export async function recordStatements<T>(
  work: () => Promise<T>,
): Promise<{ result: T; recording: StatementRecording }> {
  if (current) throw new Error('recordStatements does not nest');
  const recording: StatementRecording = { statements: [] };
  current = recording;
  try {
    const result = await work();
    return { result, recording };
  } finally {
    current = null;
  }
}

/**
 * The number of serial round trips: statements whose execution overlaps are
 * merged into one, so `Promise.all([a, b])` counts once and `await a; await b`
 * counts twice.
 */
export function serialRoundTrips(recording: StatementRecording): number {
  const intervals = recording.statements
    .map((s) => [s.startedAt, Number.isNaN(s.endedAt) ? s.startedAt : s.endedAt] as const)
    .sort((a, b) => a[0] - b[0]);
  let depth = 0;
  let reach = -Infinity;
  for (const [start, end] of intervals) {
    if (start > reach) depth += 1;
    reach = Math.max(reach, end);
  }
  return depth;
}

/** A statement's leading shape, for readable reports: verb plus first table. */
export function describeStatement(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  const verb = /^\w+/.exec(compact)?.[0]?.toLowerCase() ?? '?';
  const table = /\b(?:from|into|update)\s+"?([a-z_][a-z0-9_]*)"?/i.exec(compact)?.[1];
  return table ? `${verb} ${table}` : verb;
}
