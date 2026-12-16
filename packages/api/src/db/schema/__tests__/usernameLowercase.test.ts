/**
 * Every username is lowercase (ADR 0074), against a REAL Postgres: the constraint that
 * refuses a capital, and the migrations that lowercased the accounts that had one.
 *
 * The constraint is the backstop under the application's own refusal
 * (`USERNAME_NOT_LOWERCASE`): a write path that forgot the rule is a refused write, never
 * a name that two spellings can reach.
 *
 * The migration is run, not described. The test database is migrated already, with the
 * constraint in force, so the case that needs a capital in the table lifts the constraint
 * inside a transaction that is rolled back: the row exists for the statement under test
 * and for nothing else.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, inArray, sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../../config/postgres';
import { usernameCaseBackfills } from '../usernameCaseBackfills';
import { users } from '../users';

const CHECK_VIOLATION = '23514';

const unique = () => randomUUID().replace(/-/g, '').slice(0, 14);

const MIGRATIONS = join(__dirname, '..', '..', '..', '..', 'drizzle');
const backfill = readFileSync(join(MIGRATIONS, '0321_lowercase_usernames.sql'), 'utf8');
const settle = readFileSync(join(MIGRATIONS, '0322_lowercase_usernames_settle.sql'), 'utf8');

function pgErrorCode(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code: unknown = Reflect.get(current, 'code');
    if (typeof code === 'string') return code;
  }
  return undefined;
}

async function rejection(query: Promise<unknown>): Promise<unknown> {
  try {
    await query;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the write to be refused by the constraint, but it succeeded.');
}

class Rollback extends Error {}

/** Run `work` in a transaction and roll it back, however it ends. */
async function rolledBack(
  work: (
    tx: Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0],
  ) => Promise<void>,
) {
  try {
    await getDb().transaction(async (tx) => {
      await work(tx);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

describe('users_username_lowercase_check', () => {
  it('refuses a username with a capital, on insert and on update', async () => {
    const tag = unique();
    const error = await rejection(
      getDb()
        .insert(users)
        .values({ username: `Cap${tag}`, color: 'teal' }),
    );
    expect(pgErrorCode(error)).toBe(CHECK_VIOLATION);

    const [row] = await getDb()
      .insert(users)
      .values({ username: `low${tag}`, color: 'teal' })
      .returning({ id: users.id });
    const update = await rejection(
      getDb()
        .update(users)
        .set({ username: `Low${tag}` })
        .where(eq(users.id, row.id)),
    );
    expect(pgErrorCode(update)).toBe(CHECK_VIOLATION);
    expect(
      (await getDb().select({ u: users.username }).from(users).where(eq(users.id, row.id)))[0].u,
    ).toBe(`low${tag}`);
  });

  it('admits a lowercase name, a federated handle, and no username at all', async () => {
    const tag = unique();
    await expect(
      getDb()
        .insert(users)
        .values([
          { username: `low${tag}`, color: 'teal' },
          { username: `alice${tag}@mastodon.social`, type: 'federated', color: 'teal' },
          { color: 'teal' },
        ]),
    ).resolves.toBeDefined();
  });

  it('keeps `lower(btrim(username))` unique, so one name is one account', async () => {
    const tag = unique();
    await getDb()
      .insert(users)
      .values({ username: `taken${tag}`, color: 'teal' });

    const error = await rejection(
      getDb()
        .insert(users)
        .values({ username: ` taken${tag} `, color: 'teal' }),
    );

    // The same name with its edges trimmed is the same name: the index, not the
    // lowercase constraint, is what says so.
    expect(pgErrorCode(error)).toBe('23505');
  });
});

describe('0321_lowercase_usernames', () => {
  const liftConstraint = (
    tx: Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0],
  ) => tx.execute(sql`alter table users drop constraint users_username_lowercase_check`);

  it('lowercases an account that has a capital, and records what it was', async () => {
    await rolledBack(async (tx) => {
      await liftConstraint(tx);
      const tag = unique();
      const [capital] = await tx
        .insert(users)
        .values({ username: `Viach${tag}`, color: 'teal' })
        .returning({ id: users.id });
      const [lowercase] = await tx
        .insert(users)
        .values({ username: `fine${tag}`, color: 'teal' })
        .returning({ id: users.id });

      await tx.execute(sql.raw(backfill));

      const stored = await tx
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(inArray(users.id, [capital.id, lowercase.id]));
      expect(stored.find((row) => row.id === capital.id)?.username).toBe(`viach${tag}`);
      expect(stored.find((row) => row.id === lowercase.id)?.username).toBe(`fine${tag}`);

      const recorded = await tx
        .select()
        .from(usernameCaseBackfills)
        .where(inArray(usernameCaseBackfills.userId, [capital.id, lowercase.id]));
      expect(recorded).toEqual([
        expect.objectContaining({
          userId: capital.id,
          originalUsername: `Viach${tag}`,
          username: `viach${tag}`,
        }),
      ]);
    });
  });

  it('is idempotent: a second run, and the settle run, change nothing', async () => {
    await rolledBack(async (tx) => {
      await liftConstraint(tx);
      const tag = unique();
      const [capital] = await tx
        .insert(users)
        .values({ username: `Again${tag}`, color: 'teal' })
        .returning({ id: users.id });

      await tx.execute(sql.raw(backfill));
      await tx.execute(sql.raw(backfill));
      await tx.execute(sql.raw(settle));

      const recorded = await tx
        .select()
        .from(usernameCaseBackfills)
        .where(eq(usernameCaseBackfills.userId, capital.id));
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        originalUsername: `Again${tag}`,
        username: `again${tag}`,
      });
    });
  });

  it('can be undone from its record', async () => {
    await rolledBack(async (tx) => {
      await liftConstraint(tx);
      const tag = unique();
      const [capital] = await tx
        .insert(users)
        .values({ username: `Undo${tag}`, color: 'teal' })
        .returning({ id: users.id });
      await tx.execute(sql.raw(backfill));

      await tx.execute(sql`
        update users u set username = b.original_username
          from username_case_backfills b
         where b.user_id = u.id and u.username = b.username and u.id = ${capital.id}`);

      const [row] = await tx
        .select({ u: users.username })
        .from(users)
        .where(eq(users.id, capital.id));
      expect(row.u).toBe(`Undo${tag}`);
    });
  });

  it('follows the rename into the people-search document', async () => {
    await rolledBack(async (tx) => {
      await liftConstraint(tx);
      const tag = unique();
      const [capital] = await tx
        .insert(users)
        .values({ username: `Search${tag}`, color: 'teal' })
        .returning({ id: users.id });
      await tx.execute(sql.raw(backfill));

      const found = await tx.execute<{ username: string }>(
        sql`select username from people_search_documents where user_id = ${capital.id}`,
      );
      expect([...found].map((row) => row.username)).toEqual([`search${tag}`]);
    });
  });
});
