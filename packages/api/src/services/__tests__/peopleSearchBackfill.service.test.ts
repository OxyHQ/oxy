/**
 * The people-search backfill against a REAL Postgres.
 *
 * "Existing rows" are made by deleting their documents, which is the state every
 * account was in before the triggers existed. A pass walks the whole of `users`,
 * including rows other suites left in this database; the assertions are about
 * the rows each test wrote and about the state row.
 */

import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { PEOPLE_SEARCH_BACKFILL_VARIABLE } from '../../config/peopleSearchFlags';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { peopleSearchBackfills, peopleSearchDocuments } from '../../db/schema/peopleSearch';
import { PEOPLE_SEARCH_TRIGGERS } from '../../db/schema/peopleSearchTriggers';
import { userLocations } from '../../db/schema/userLocations';
import { users } from '../../db/schema/users';
import {
  type PeopleSearchBackfillStep,
  runPeopleSearchBackfill,
  runPeopleSearchBackfillBatch,
} from '../peopleSearchBackfill.service';

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const unique = () => randomUUID().replace(/-/g, '');

/** No rests, so a test runs batches back to back. */
const NOW = { batchSize: 500, minPauseMs: 0, pauseFactor: 0 } as const;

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
  await getDb().delete(peopleSearchBackfills);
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

  it('gives way to a writer, rolls back and rests', async () => {
    // The lowest id there is, so the first batch holds it, and one it must lock.
    const account = await legacyAccount({ id: `0000-${unique()}` });
    await runPeopleSearchBackfillBatch(NOW);

    await getDb().transaction(async (writer) => {
      await writer.execute(sql`select 1 from users where id = ${account} for update`);
      expect(await runPeopleSearchBackfillBatch(NOW)).toEqual({ status: 'blocked' });
    });

    expect((await state()).cursor).toBeNull();
    expect(await documentOf(account)).toBeUndefined();
    expect(await runPeopleSearchBackfillBatch(NOW)).toMatchObject({ status: 'waiting' });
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
