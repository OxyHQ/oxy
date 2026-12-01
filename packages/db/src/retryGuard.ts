/**
 * postgres.js 3.x corrupts the values of a prepared query it retries. This
 * module closes that for every postgres.js client this package builds.
 *
 * ## The bug (porsager/postgres#1197, fixed in 4.0 by #1198, not in 3.4.10)
 *
 * postgres.js 3.x serialises a query's parameters IN PLACE while it writes the
 * Bind message (`connection.js`, `Bind`: `parameters[i] = serialise(x)`). When
 * the server refuses a prepared statement with `RevalidateCachedQuery` (0A000,
 * "cached plan must not change result type", after a migration) or
 * `FetchPreparedStatement` (26000, the statement is gone), postgres.js runs the
 * same query object again (`retry`), and `build` keeps the array it already
 * has (`q.parameters = q.parameters || parameters`). The second Bind serialises
 * the serialised text:
 *
 * - a boolean's `'t'` becomes `'f'` (`'t' === true` is false);
 * - bytes become the hex of their hex (`\x6162` is stored as `\x5c7836313632`);
 * - a `sql.json()` value is `JSON.stringify`'d twice and stored as a jsonb
 *   STRING.
 *
 * Outside a transaction the retry succeeds, so the corrupted value is written
 * (or a `where flag = true` reads the opposite rows). Every tagged-template
 * query (`sql\`…\``) is prepared by default, so this is not about opting in:
 * any raw query binding a boolean, bytes or JSON, run right after a migration
 * that changes its result type, is exposed. Inside a transaction the first
 * error has already aborted it, so the retry is refused and nothing is written.
 *
 * ## The fix
 *
 * One accessor on postgres.js's `Query.prototype`: `parameters` is kept per
 * query (in a WeakMap) and every read returns a COPY, so Bind serialises the
 * copy and a retry binds the values the caller gave, which is exactly what
 * upstream's fix does (it serialises into a fresh array). Nothing else reads
 * the array: its other readers take its length, or attach it to an error.
 *
 * Installed from {@link openPostgresClient} on the `Query` class of the
 * postgres.js copy that client came from, once per class (a process may load
 * the ESM and CommonJS builds, or two versions). It touches only a 3.x
 * `Query`: one whose prototype does not already define `parameters` (4.x has
 * its own getter there) and that has 3.x's `describe`, `cursor` and `simple`
 * methods. Anything else is left alone. `Bun.SQL` is never touched.
 */

import type postgres from 'postgres';

/** Each 3.x query's parameter array, held off the instance. */
const held = new WeakMap<object, unknown[]>();

/** `Query` prototypes already guarded (or already judged not to need it). */
const seen = new WeakSet<object>();

/** What {@link guardRetriedParameters} did with a client's `Query` class. */
export type RetryGuardOutcome = 'installed' | 'already-installed' | 'not-applicable';

/**
 * Whether `prototype` is a postgres.js `Query` (3.x's methods). Whether it has
 * the bug is the separate question of whether it already defines `parameters`:
 * 4.x does, with its own getter; 3.x keeps a plain field on the instance.
 */
function isQueryLike(prototype: object): boolean {
  return ['describe', 'cursor', 'simple', 'handle'].every(
    (method) => typeof Reflect.get(prototype, method) === 'function',
  );
}

/**
 * Guard the `Query` class `client` builds its queries from (see the module
 * header). Idempotent, and a no-op on a postgres.js without the bug.
 */
export function guardRetriedParameters(client: postgres.Sql): RetryGuardOutcome {
  // Building a query does not run it: postgres.js sends a query only once it
  // is awaited (`Query.handle`), and this one never is.
  // Only a client postgres.js built (its resolved settings carry `shared`) is
  // probed, so a stand-in sees no extra query.
  const settings: unknown = Reflect.get(client, 'options');
  if (typeof settings !== 'object' || settings === null || !('shared' in settings)) {
    return 'not-applicable';
  }
  let probe: unknown;
  try {
    probe = client.unsafe('');
  } catch {
    return 'not-applicable';
  }
  const prototype: object | null =
    typeof probe === 'object' && probe !== null ? Object.getPrototypeOf(probe) : null;
  if (prototype === null) return 'not-applicable';
  if (!isQueryLike(prototype)) {
    // Not postgres.js (a stand-in, say): it may have started work, so a
    // rejection it settles with must not go unhandled. A real Query is never
    // awaited here, since awaiting one sends it.
    if (typeof (probe as { catch?: unknown }).catch === 'function') {
      (probe as Promise<unknown>).catch(() => undefined);
    }
    return 'not-applicable';
  }
  if (seen.has(prototype)) {
    return Object.getOwnPropertyDescriptor(prototype, 'parameters')?.get === readParameters
      ? 'already-installed'
      : 'not-applicable';
  }
  seen.add(prototype);
  if (Object.getOwnPropertyDescriptor(prototype, 'parameters') !== undefined) {
    return 'not-applicable';
  }
  Object.defineProperty(prototype, 'parameters', {
    configurable: true,
    enumerable: false,
    get: readParameters,
    set: writeParameters,
  });
  return 'installed';
}

function readParameters(this: object): unknown[] | undefined {
  const parameters = held.get(this);
  return parameters === undefined ? undefined : [...parameters];
}

function writeParameters(this: object, value: unknown): void {
  if (Array.isArray(value)) held.set(this, [...value]);
  else held.delete(this);
}
