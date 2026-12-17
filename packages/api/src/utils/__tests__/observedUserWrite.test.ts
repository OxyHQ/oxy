/**
 * `updateUserObserved` compares the row its UPDATE returned with the row it
 * locked before writing — real Postgres, so the comparison runs on the values
 * the database produced (dates, arrays, SQL expressions), not on the input.
 */
import { randomUUID } from 'node:crypto';
import { eq, sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { userService } from '../../services/user.service';
import { publicUserColumns } from '../publicUserProjection';
import { useEmfWriterForTests } from '../emfPublishers';
import {
  countIdentityWriteInvalidation,
  observedUserColumns,
  sameObservedRow,
  UNOBSERVED_USER_COLUMNS,
  updateUserObserved,
} from '../observedUserWrite';

beforeAll(connectPostgres);
afterAll(closePostgres);

async function makeUser(over: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const local = `obs${randomUUID().replaceAll('-', '').slice(0, 14)}`;
  const [row] = await getDb()
    .insert(users)
    .values({ type: 'federated', username: `${local}@obs.example`, bio: 'bio', ...over })
    .returning({ id: users.id });
  return row.id;
}

function write(userId: string, set: Parameters<typeof updateUserObserved>[2]) {
  return getDb().transaction((tx) => updateUserObserved(tx, eq(users.id, userId), set));
}

describe('updateUserObserved', () => {
  it('reports a changed text column, and the same value again as unchanged', async () => {
    const id = await makeUser();
    expect(await write(id, { bio: 'new bio' })).toEqual({ written: true, changed: true });
    expect(await write(id, { bio: 'new bio' })).toEqual({ written: true, changed: false });
  });

  it('a value cleared to NULL is a change; NULL written over NULL is not', async () => {
    const id = await makeUser();
    expect(await write(id, { bio: null })).toEqual({ written: true, changed: true });
    expect(await write(id, { bio: null })).toEqual({ written: true, changed: false });
  });

  it('compares timestamps by instant and arrays by content', async () => {
    const at = new Date('2026-01-02T03:04:05.678Z');
    const id = await makeUser({ federationUnavailableAt: at, languages: ['en', 'es'] });
    expect(
      await write(id, { federationUnavailableAt: new Date(at.getTime()), languages: ['en', 'es'] }),
    ).toEqual({ written: true, changed: false });
    expect(await write(id, { languages: ['es', 'en'] })).toEqual({ written: true, changed: true });
    expect(await write(id, { federationUnavailableAt: null })).toEqual({
      written: true,
      changed: true,
    });
  });

  it('compares what an SQL expression produced', async () => {
    const id = await makeUser({ bio: 'same' });
    expect(await write(id, { bio: sql`${users.bio}` })).toEqual({ written: true, changed: false });
    expect(await write(id, { bio: sql`${users.bio} || '!'` })).toEqual({
      written: true,
      changed: true,
    });
  });

  it('bookkeeping columns never count, alone or beside an unchanged column', async () => {
    const id = await makeUser();
    expect(
      await write(id, {
        federationLastResolvedAt: new Date(),
        federationLastAvatarFetchedAt: new Date(),
        federationAvatarETag: `"${randomUUID()}"`,
        federationAvatarAttempts: 3,
      }),
    ).toEqual({ written: true, changed: false });
    expect(await write(id, { bio: 'bio', federationLastResolvedAt: new Date() })).toEqual({
      written: true,
      changed: false,
    });
  });

  it('several changed columns are still one answer', async () => {
    const id = await makeUser();
    expect(await write(id, { bio: 'x', description: 'y', pronouns: 'she_her' })).toEqual({
      written: true,
      changed: true,
    });
  });

  it('a WHERE that matches no row writes and changes nothing', async () => {
    const id = await makeUser();
    const outcome = await getDb().transaction((tx) =>
      updateUserObserved(tx, sql`${users.id} = ${id} and ${users.avatar} = 'nope'`, { bio: 'z' }),
    );
    expect(outcome).toEqual({ written: false, changed: false });
    const [row] = await getDb().select({ bio: users.bio }).from(users).where(eq(users.id, id));
    expect(row.bio).toBe('bio');
  });
});

describe('observedUserColumns / sameObservedRow', () => {
  it('selects every written column but the bookkeeping ones, and skips undefined', () => {
    const selection = observedUserColumns({
      bio: 'b',
      avatar: null,
      updatedAt: new Date(),
      federationLastResolvedAt: new Date(),
      description: undefined,
    });
    expect(Object.keys(selection).sort()).toEqual(['avatar', 'bio']);
  });

  it('lists only real columns as unobserved', () => {
    const columns = Object.keys(users) as string[];
    for (const name of UNOBSERVED_USER_COLUMNS) expect(columns).toContain(name);
  });

  it('a missing row on either side is a change (fail open)', () => {
    expect(sameObservedRow(undefined, { bio: 'b' })).toBe(false);
    expect(sameObservedRow({ bio: 'b' }, undefined)).toBe(false);
    expect(sameObservedRow({ bio: 'b' }, { bio: 'b' })).toBe(true);
    expect(sameObservedRow({ bio: 'b' }, { bio: 'c' })).toBe(false);
  });
});

describe('countIdentityWriteInvalidation', () => {
  afterEach(() => useEmfWriterForTests(undefined));

  it('counts each decision by source and outcome on Oxy/Identity', () => {
    const lines: string[] = [];
    useEmfWriterForTests((line) => lines.push(line));

    countIdentityWriteInvalidation('refresh', false);
    countIdentityWriteInvalidation('refresh', false);
    countIdentityWriteInvalidation('avatar', true);
    // Flushes the shared publisher.
    useEmfWriterForTests((line) => lines.push(line));

    const rows = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          Source: 'refresh',
          Outcome: 'unchanged',
          IdentityWriteInvalidation: 2,
        }),
        expect.objectContaining({
          Source: 'avatar',
          Outcome: 'published',
          IdentityWriteInvalidation: 1,
        }),
      ]),
    );
    expect(rows[0]._aws).toMatchObject({
      CloudWatchMetrics: [expect.objectContaining({ Namespace: 'Oxy/Identity' })],
    });
  });
});

describe('updateUserObserved lock strength', () => {
  /** Whether another connection can take the FK-check lock (`FOR KEY SHARE`) right now. */
  async function keyShareAvailable(id: string): Promise<boolean> {
    try {
      await getDb().execute(
        sql`select 1 from ${users} where ${users.id} = ${id} for key share nowait`,
      );
      return true;
    } catch {
      return false;
    }
  }

  it('takes NO KEY UPDATE: a foreign-key check on the same account does not wait', async () => {
    const id = await makeUser();
    const seen = await getDb().transaction(async (tx) => {
      await updateUserObserved(tx, eq(users.id, id), { bio: `locked ${randomUUID()}` });
      // Still inside the transaction: the row lock is held until commit.
      return keyShareAvailable(id);
    });
    expect(seen).toBe(true);
  });

  it('control: FOR UPDATE on the row would block that check (the probe can tell)', async () => {
    const id = await makeUser();
    const seen = await getDb().transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, id)).for('update');
      return keyShareAvailable(id);
    });
    expect(seen).toBe(false);
  });

  it('refuses to run without a WHERE clause, and writes nothing', async () => {
    const id = await makeUser({ bio: 'untouched' });
    await expect(
      getDb().transaction((tx) =>
        updateUserObserved(tx, undefined as unknown as ReturnType<typeof eq>, { bio: 'all' }),
      ),
    ).rejects.toThrow('WHERE');
    const [row] = await getDb().select({ bio: users.bio }).from(users).where(eq(users.id, id));
    expect(row.bio).toBe('untouched');
  });
});

describe('the unobserved columns other than updatedAt are served by no read path', () => {
  const SERVED_BUT_NOT_SIGNALLED = 'updatedAt';
  const sentinelAt = new Date('2011-11-11T11:11:11.111Z');
  const sentinels = {
    federationLastResolvedAt: sentinelAt,
    federationLastAvatarFetchedAt: sentinelAt,
    federationAvatarRetryAt: sentinelAt,
    federationAvatarETag: '"sentinel-etag-7c1f"',
    federationAvatarLastModified: 'sentinel-last-modified-7c1f',
    federationAvatarAttempts: 987_654,
    federationAvatarFailure: 'sentinel-failure-7c1f',
  };

  it('covers exactly the seven columns', () => {
    expect(new Set(Object.keys(sentinels))).toEqual(
      new Set([...UNOBSERVED_USER_COLUMNS].filter((name) => name !== SERVED_BUT_NOT_SIGNALLED)),
    );
  });

  it('none is a public projection column', () => {
    for (const name of Object.keys(sentinels))
      expect(Object.keys(publicUserColumns)).not.toContain(name);
  });

  it('none reaches readAccountDocument or formatUserResponse, even from a full row', async () => {
    const id = await makeUser(sentinels);
    const [row] = await getDb().select().from(users).where(eq(users.id, id));
    const document = await userService.readAccountDocument(id);
    const outputs = [
      document,
      userService.formatUserResponse(row as never),
      userService.formatUserResponse(row as never, undefined, { includePrivateFields: true }),
      userService.formatUserResponse(document as never, undefined, { includePrivateFields: true }),
    ];
    for (const output of outputs) {
      const json = JSON.stringify(output);
      expect(json).not.toContain(sentinelAt.toISOString());
      expect(json).not.toContain('7c1f');
      expect(json).not.toContain('987654');
      for (const name of Object.keys(sentinels)) expect(json).not.toContain(`"${name}"`);
    }
  });
});
