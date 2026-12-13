import { getDb } from '../../config/postgres';

/**
 * Records every SQL statement the API's database handle sends while `run` executes
 * (read through the postgres.js client the drizzle handle sits on), and returns the
 * result with the statements in order. A transaction's own statements go through a
 * separate client and are not recorded; the callers here read.
 *
 * It lets a privacy test state "this path never touched table X" and "these two paths
 * issued the same number of reads" as facts about the SQL, not as a mock's promise.
 */
export async function recordQueries<T>(
  run: () => Promise<T>,
): Promise<{ result: T; statements: string[] }> {
  const client = getDb().$client;
  const original = client.unsafe.bind(client);
  const statements: string[] = [];
  const recording = ((query: string, ...rest: unknown[]) => {
    statements.push(query);
    return (original as (query: string, ...rest: unknown[]) => unknown)(query, ...rest);
  }) as typeof client.unsafe;
  client.unsafe = recording;
  try {
    return { result: await run(), statements };
  } finally {
    client.unsafe = original;
  }
}

/** True when any recorded statement mentions one of the tables. */
export function touchesTable(statements: readonly string[], ...tables: string[]): boolean {
  return statements.some((statement) => tables.some((table) => statement.includes(`"${table}"`)));
}
