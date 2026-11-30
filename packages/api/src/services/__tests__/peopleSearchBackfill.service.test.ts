/**
 * The people-search backfill against a REAL Postgres.
 *
 * "Existing rows" are made by deleting their documents, which is the state every
 * account was in before the triggers existed. A pass walks the whole of `users`,
 * including rows other suites left in this database; the assertions are about
 * the rows each test wrote and about the state row.
 */

import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  PEOPLE_SEARCH_BACKFILL_BLOCKED_VARIABLE,
  PEOPLE_SEARCH_BACKFILL_VARIABLE,
  peopleSearchBackfillBlocked,
} from '../../config/peopleSearchFlags';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { peopleSearchBackfills, peopleSearchDocuments } from '../../db/schema/peopleSearch';
import { PEOPLE_SEARCH_TRIGGERS } from '../../db/schema/peopleSearchTriggers';
import { userLocations } from '../../db/schema/userLocations';
import { users } from '../../db/schema/users';
import { logger } from '../../utils/logger';
import {
  type PeopleSearchBackfillStep,
  resetPeopleSearchBackfillForTests,
  runPeopleSearchBackfill,
  runPeopleSearchBackfillBatch,
} from '../peopleSearchBackfill.service';

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const unique = () => randomUUID().replace(/-/g, '');

/**
 * No rests, so a test runs batches back to back, and a clock outside every
 * blocked window whenever the suite runs.
 */
const NOW = {
  batchSize: 500,
  minPauseMs: 0,
  pauseFactor: 0,
  writesPerSecond: Number.POSITIVE_INFINITY,
  walBytesPerSecond: Number.POSITIVE_INFINITY,
  now: () => new Date('2026-12-15T12:00:00Z'),
} as const;

/** The lowest ids there are, so the first batch holds them. */
const firstId = () => `0000-${unique()}`;

/** Make the first `count` accounts of a pass ones it must write for; the lowest id. */
async function unfillFirst(count: number): Promise<string> {
  for (let index = 0; index < count; index += 1) await legacyAccount({ id: firstId() });
  const first = await getDb().select({ id: users.id }).from(users).orderBy(users.id).limit(count);
  await getDb()
    .delete(peopleSearchDocuments)
    .where(
      inArray(
        peopleSearchDocuments.userId,
        first.map((row) => row.id),
      ),
    );
  return first[0].id;
}

/** Milliseconds from now until the state row lets the next batch start. */
async function recordedRestMs(): Promise<number> {
  const [row] = await getDb().execute<{ ms: number }>(sql`
    select (extract(epoch from next_batch_at - clock_timestamp()) * 1000)::float8 as ms
    from people_search_backfills`);
  return row.ms;
}

/** Hold a user row as a writer would while `work` runs. */
async function whileHolding(userId: string, work: () => Promise<void>) {
  await getDb().transaction(async (writer) => {
    await writer.execute(sql`select 1 from users where id = ${userId} for update`);
    await work();
  });
}

async function legacyAccount(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ color: 'teal', ...fields })
    .returning({ id: users.id });
  await getDb().execute(sql`delete from people_search_documents where user_id = ${row.id}`);
  return row.id;
}

async function legacyPlace(userId: string): Promise<string> {
  const [row] = await getDb()
    .insert(userLocations)
    .values({ userId, locationKey: unique(), name: 'Home', city: 'Málaga' })
    .returning({ id: userLocations.id });
  await getDb().execute(sql`delete from people_search_places where location_id = ${row.id}`);
  return row.id;
}

async function state() {
  const [row] = await getDb().select().from(peopleSearchBackfills);
  return row;
}

async function documentOf(userId: string) {
  const [row] = await getDb()
    .select()
    .from(peopleSearchDocuments)
    .where(eq(peopleSearchDocuments.userId, userId));
  return row;
}

/** Run batches until a pass finishes, or the documents are ready. */
async function finishPass(): Promise<PeopleSearchBackfillStep> {
  const before = (await state())?.passes ?? 0;
  for (let turn = 0; turn < 10_000; turn += 1) {
    const step = await runPeopleSearchBackfillBatch(NOW);
    if (step.status === 'ready' || (await state()).passes > before) return step;
  }
  throw new Error('the pass never finished');
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await getDb().delete(peopleSearchBackfills);
  await closePostgres();
});

beforeEach(async () => {
  delete process.env[PEOPLE_SEARCH_BACKFILL_VARIABLE];
  delete process.env[PEOPLE_SEARCH_BACKFILL_BLOCKED_VARIABLE];
  resetPeopleSearchBackfillForTests();
  jest.clearAllMocks();
  await getDb().delete(peopleSearchBackfills);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('filling and verifying', () => {
  it('fills what is missing, then is ready after a pass that writes nothing', async () => {
    const account = await legacyAccount({ nameDisplay: 'Facu Díaz' });
    const place = await legacyPlace(account);

    await finishPass();
    expect((await documentOf(account)).nameDisplay).toBe('facu diaz');
    const [found] = await getDb().execute<{ search_text: string }>(
      sql`select search_text from people_search_places where location_id = ${place}`,
    );
    expect(found.search_text).toBe('home\nmalaga');
    // The filling pass wrote, so nothing is verified yet.
    expect(await state()).toMatchObject({ passes: 1, passWrites: 0, readyAt: null });
    expect((await state()).totalWrites).toBeGreaterThanOrEqual(2);

    expect(await finishPass()).toEqual({ status: 'ready' });
    expect((await state()).readyAt).toBeInstanceOf(Date);
    expect(await runPeopleSearchBackfillBatch(NOW)).toEqual({ status: 'ready' });
  });

  it('repairs drift and stays unready until a whole pass is clean', async () => {
    const account = await legacyAccount({ nameFirst: 'Ada' });
    await finishPass();
    await getDb().execute(
      sql`update people_search_documents set search_text = 'drift' where user_id = ${account}`,
    );

    await finishPass();
    expect((await documentOf(account)).searchText).toBe('ada');
    expect((await state()).readyAt).toBeNull();

    expect(await finishPass()).toEqual({ status: 'ready' });
  });

  it('is not ready while a trigger that maintains the documents is disabled', async () => {
    const trigger = sql.identifier(PEOPLE_SEARCH_TRIGGERS.accountUpdate);
    await getDb().execute(sql`alter table users disable trigger ${trigger}`);
    try {
      await finishPass();
      await finishPass();
      // The second pass had nothing left to write, and still did not pass.
      expect(await state()).toMatchObject({ passes: 2, readyAt: null });
    } finally {
      await getDb().execute(sql`alter table users enable trigger ${trigger}`);
    }
    expect(await finishPass()).toEqual({ status: 'ready' });
  });

  it('resumes from where it stopped', async () => {
    await legacyAccount();
    await legacyAccount();
    const one = { ...NOW, batchSize: 1 };

    await runPeopleSearchBackfillBatch(one); // creates the state row
    await runPeopleSearchBackfillBatch(one);
    const first = (await state()).cursor;
    await runPeopleSearchBackfillBatch(one);

    expect(first).not.toBeNull();
    expect(((await state()).cursor as string) > (first as string)).toBe(true);
  });

  it('works through whole passes within a turn', async () => {
    await legacyAccount({ nameFirst: 'Ada' });

    expect(await runPeopleSearchBackfill({ ...NOW, budgetMs: 60_000 })).toEqual({
      status: 'ready',
    });
  });
});

describe('pacing', () => {
  it('rests between batches, for every task', async () => {
    await runPeopleSearchBackfillBatch(NOW);
    const ran = await runPeopleSearchBackfillBatch({ ...NOW, minPauseMs: 60_000 });
    expect(ran).toMatchObject({ status: 'ran', pauseMs: 60_000 });

    const next = await runPeopleSearchBackfillBatch(NOW);

    expect(next.status).toBe('waiting');
    expect((next as { waitMs: number }).waitMs).toBeGreaterThan(30_000);
  });

  it('runs one batch at a time', async () => {
    await runPeopleSearchBackfillBatch(NOW);
    const before = await state();

    await getDb().transaction(async (other) => {
      await other.select().from(peopleSearchBackfills).for('update');
      expect(await runPeopleSearchBackfillBatch(NOW)).toEqual({
        status: 'waiting',
        waitMs: null,
      });
    });

    expect((await state()).cursor).toBe(before.cursor);
  });

  it('rests for the time the documents it wrote are allowed', async () => {
    await unfillFirst(1);
    await runPeopleSearchBackfillBatch(NOW);

    const step = await runPeopleSearchBackfillBatch({ ...NOW, batchSize: 1, writesPerSecond: 0.1 });

    expect(step).toMatchObject({ status: 'ran', written: 1, pauseMs: 10_000 });
    expect(await recordedRestMs()).toBeGreaterThan(8_000);
  });

  it('records a longer rest, after COMMIT, for the WAL the server wrote', async () => {
    await unfillFirst(1);
    await runPeopleSearchBackfillBatch(NOW);

    const step = await runPeopleSearchBackfillBatch({ ...NOW, walBytesPerSecond: 1 });

    // Capped, however much was written.
    expect(step).toMatchObject({ status: 'ran', pauseMs: 30_000 });
    expect(await recordedRestMs()).toBeGreaterThan(25_000);
  });
});

describe('a busy database', () => {
  it('takes no batch, and rests longer each time', async () => {
    await runPeopleSearchBackfillBatch(NOW); // creates the state row
    const account = await unfillFirst(1);
    // More waiters than none allows: as when commits queue for the standbys.
    const busy = { ...NOW, maxSyncRepWaiters: -1 };

    expect(await runPeopleSearchBackfillBatch(busy)).toEqual({ status: 'waiting', waitMs: 30_000 });
    expect(await recordedRestMs()).toBeGreaterThan(25_000);
    expect(await documentOf(account)).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith('People search backfill waits for a busy database', {
      syncRepWaiters: 0,
      replicaLagSeconds: null,
      pauseMs: 30_000,
    });

    await getDb().update(peopleSearchBackfills).set({ nextBatchAt: sql`clock_timestamp()` });
    expect(await runPeopleSearchBackfillBatch(busy)).toEqual({ status: 'waiting', waitMs: 60_000 });
  });
});

describe('a batch that fails', () => {
  /** An account the next batch must lock. */
  async function fillingAccount(): Promise<string> {
    await runPeopleSearchBackfillBatch(NOW); // creates the state row
    const account = await unfillFirst(1);
    return account;
  }

  it('gives way to a writer, rolls back and rests', async () => {
    const account = await fillingAccount();

    await whileHolding(account, async () => {
      expect(await runPeopleSearchBackfillBatch(NOW)).toEqual({ status: 'blocked' });
    });

    expect((await state()).cursor).toBeNull();
    expect(await documentOf(account)).toBeUndefined();
    resetPeopleSearchBackfillForTests(); // as another task would see it
    expect(await runPeopleSearchBackfillBatch(NOW)).toMatchObject({ status: 'waiting' });
    expect(await recordedRestMs()).toBeGreaterThan(25_000);
  });

  it('records a rest for every task when a statement runs out of time', async () => {
    const account = await fillingAccount();

    await whileHolding(account, async () => {
      expect(
        await runPeopleSearchBackfillBatch({
          ...NOW,
          lockTimeoutMs: 10_000,
          statementTimeoutMs: 300,
        }),
      ).toEqual({ status: 'failed', pauseMs: 30_000 });
    });

    expect((await state()).cursor).toBeNull();
    expect(await documentOf(account)).toBeUndefined();
    resetPeopleSearchBackfillForTests();
    expect(await runPeopleSearchBackfillBatch(NOW)).toMatchObject({ status: 'waiting' });
    expect(await recordedRestMs()).toBeGreaterThan(25_000);
    expect(logger.error).toHaveBeenCalledWith(
      'peopleSearch.backfill.batch_failed',
      expect.objectContaining({ message: expect.stringContaining('statement timeout') }),
      { sqlState: '57014', pauseMs: 30_000 },
    );
    // The statement and the ids it was given stay out of the log.
    expect(JSON.stringify(jest.mocked(logger.error).mock.calls)).not.toContain(account);
  });

  it('halves the batch after a statement timeout, and grows it back', async () => {
    await runPeopleSearchBackfillBatch(NOW);
    const lowest = await unfillFirst(8);
    const options = { ...NOW, batchSize: 4, backoffMs: 0 };
    const walked = async () => {
      const [row] = await getDb().execute<{ walked: number }>(
        sql`select count(*)::int as walked from users where id <= ${(await state()).cursor}`,
      );
      return row.walked;
    };

    await whileHolding(lowest, async () => {
      expect(
        await runPeopleSearchBackfillBatch({
          ...options,
          lockTimeoutMs: 10_000,
          statementTimeoutMs: 300,
        }),
      ).toMatchObject({ status: 'failed' });
    });

    await runPeopleSearchBackfillBatch(options);
    expect(await walked()).toBe(2);
    await runPeopleSearchBackfillBatch(options);
    expect(await walked()).toBe(6);
  });

  it('records a rest after any other error, such as a dropped connection', async () => {
    const account = await fillingAccount();
    const db = getDb();
    const real = db.transaction.bind(db);
    const dropped = Object.assign(new Error('write CONNECTION_CLOSED'), {
      code: 'CONNECTION_CLOSED',
    });
    // The claim commits, the batch loses its connection, the database answers again.
    jest
      .spyOn(db, 'transaction')
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(dropped)
      .mockImplementation(real);

    expect(await runPeopleSearchBackfillBatch(NOW)).toEqual({ status: 'failed', pauseMs: 30_000 });

    jest.restoreAllMocks();
    resetPeopleSearchBackfillForTests();
    expect(await documentOf(account)).toBeUndefined();
    expect(await runPeopleSearchBackfillBatch(NOW)).toMatchObject({ status: 'waiting' });
    expect(await recordedRestMs()).toBeGreaterThan(25_000);
  });

  it('has already left its rest behind when nothing more can be written', async () => {
    await fillingAccount();
    const db = getDb();
    const real = db.transaction.bind(db);
    // As when the batch takes its process down: no write follows the claim.
    jest.spyOn(db, 'transaction').mockImplementationOnce(real).mockRejectedValue(new Error('gone'));

    expect(await runPeopleSearchBackfillBatch(NOW)).toEqual({ status: 'failed', pauseMs: 30_000 });

    jest.restoreAllMocks();
    resetPeopleSearchBackfillForTests();
    expect(await recordedRestMs()).toBeGreaterThan(25_000);
    expect(await runPeopleSearchBackfillBatch(NOW)).toMatchObject({ status: 'waiting' });
  });

  it('rests in the process, longer each time, when the database cannot record it', async () => {
    const transaction = jest
      .spyOn(getDb(), 'transaction')
      .mockRejectedValue(new Error('connection refused'));
    const options = { ...NOW, backoffMs: 20 };

    expect(await runPeopleSearchBackfillBatch(options)).toEqual({ status: 'failed', pauseMs: 20 });
    transaction.mockClear();
    expect(await runPeopleSearchBackfillBatch(options)).toMatchObject({ status: 'waiting' });
    expect(transaction).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await runPeopleSearchBackfillBatch(options)).toEqual({ status: 'failed', pauseMs: 40 });
    expect(logger.error).toHaveBeenLastCalledWith(
      'peopleSearch.backfill.batch_failed',
      expect.any(Error),
      { sqlState: undefined, pauseMs: 40 },
    );
  });
});

describe('progress and shutdown', () => {
  it('counts progress across turns and logs it at most once an interval', async () => {
    const turn = (progressLogIntervalMs: number) =>
      runPeopleSearchBackfill({ ...NOW, batchSize: 1, budgetMs: 0, progressLogIntervalMs });
    const progressLogs = () =>
      jest
        .mocked(logger.info)
        .mock.calls.filter(([message]) => message === 'People search backfill progress');
    await legacyAccount({ id: firstId() });
    await legacyAccount({ id: firstId() });
    await legacyAccount({ id: firstId() });
    await runPeopleSearchBackfillBatch(NOW); // creates the state row

    await turn(60_000);
    await turn(60_000);
    expect(progressLogs()).toHaveLength(1);
    await turn(0);

    expect(progressLogs()).toHaveLength(2);
    expect(progressLogs()[1][1]).toMatchObject({ stage: 'accounts', pass: 1, batches: 2 });
  });

  it('starts nothing once the process is stopping', async () => {
    expect(await runPeopleSearchBackfill({ ...NOW, signal: AbortSignal.abort() })).toEqual({
      status: 'stopped',
    });
    expect(await state()).toBeUndefined();
  });

  it('ends a rest when the process stops', async () => {
    const stopping = new AbortController();
    const timer = setTimeout(() => stopping.abort(), 500);
    const started = Date.now();

    const result = await runPeopleSearchBackfill({
      ...NOW,
      minPauseMs: 60_000,
      budgetMs: 120_000,
      signal: stopping.signal,
    });

    clearTimeout(timer);
    expect(result).toEqual({ status: 'stopped' });
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

describe('blocked time windows', () => {
  const blockedAt = (instant: string) => peopleSearchBackfillBlocked(new Date(instant));

  it.each([
    ['2026-11-30T01:58:59Z', false],
    ['2026-11-30T01:59:00Z', true],
    ['2026-11-30T02:00:00Z', true],
    ['2026-11-30T06:59:59Z', true],
    ['2026-11-30T07:00:00Z', false],
    ['2026-12-01T03:00:00Z', false],
  ])('by default, %s is blocked: %s', (instant, expected) => {
    expect(blockedAt(instant)).toBe(expected);
  });

  it('adds daily and one-off windows to the built-in one', () => {
    process.env[PEOPLE_SEARCH_BACKFILL_BLOCKED_VARIABLE] =
      '13:00-21:00, 23:30-00:15,2026-12-05T02:00Z/2026-12-05T07:00Z';

    expect(blockedAt('2026-12-01T13:00:00Z')).toBe(true);
    expect(blockedAt('2026-12-01T21:00:00Z')).toBe(false);
    expect(blockedAt('2026-12-01T23:45:00Z')).toBe(true);
    expect(blockedAt('2026-12-01T00:14:00Z')).toBe(true);
    expect(blockedAt('2026-12-01T00:15:00Z')).toBe(false);
    expect(blockedAt('2026-12-05T04:00:00Z')).toBe(true);
    expect(blockedAt('2026-11-30T04:00:00Z')).toBe(true);
  });

  it.each([
    '02:00',
    '25:00-26:00',
    '07:00-07:00',
    '2026-12-05T07:00Z/2026-12-05T02:00Z',
    '2026-12-05/2026-12-06',
    'off',
  ])('blocks at all times when a window cannot be read: %s', (value) => {
    process.env[PEOPLE_SEARCH_BACKFILL_BLOCKED_VARIABLE] = value;

    expect(blockedAt('2026-12-15T12:00:00Z')).toBe(true);
  });

  it('starts no batch inside a window', async () => {
    expect(
      await runPeopleSearchBackfill({ ...NOW, now: () => new Date('2026-11-30T04:00:00Z') }),
    ).toEqual({ status: 'window' });
    expect(await state()).toBeUndefined();
  });

  it('stops at the window that opens while it works', async () => {
    const clock = jest
      .fn()
      .mockReturnValueOnce(new Date('2026-11-30T01:58:00Z'))
      .mockReturnValue(new Date('2026-11-30T01:59:30Z'));

    expect(await runPeopleSearchBackfill({ ...NOW, budgetMs: 60_000, now: clock })).toEqual({
      status: 'window',
    });
    expect((await state()).totalWrites).toBe(0);
  });
});

describe('the pause switch', () => {
  it.each(['off', 'OFF', 'stop', '0'])('does nothing when it reads %s', async (value) => {
    process.env[PEOPLE_SEARCH_BACKFILL_VARIABLE] = value;

    expect(await runPeopleSearchBackfill(NOW)).toEqual({ status: 'paused' });
    expect(await state()).toBeUndefined();
  });

  it.each(['', 'on'])('runs when it reads %j', async (value) => {
    process.env[PEOPLE_SEARCH_BACKFILL_VARIABLE] = value;

    await runPeopleSearchBackfill({ ...NOW, budgetMs: 100 });

    expect(await state()).toBeDefined();
  });
});
