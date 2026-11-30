/**
 * Which query people search serves, and what a shadow run reports.
 */

import { sql } from 'drizzle-orm';
import { markPeopleSearchReady } from '../../../test-support/foldedPeopleSearch';
import { PEOPLE_SEARCH_FOLDED_VARIABLE } from '../../config/peopleSearchFlags';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { peopleSearchBackfills } from '../../db/schema/peopleSearch';
import { PEOPLE_SEARCH_DOCUMENTS_VERSION } from '../../db/schema/peopleSearchTriggers';
import { logger } from '../../utils/logger';
import {
  compareFoldedPeopleSearch,
  peopleSearchPlan,
  resetPeopleSearchModeForTests,
  servePeopleSearch,
} from '../peopleSearchMode.service';

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const info = jest.mocked(logger.info);

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  delete process.env[PEOPLE_SEARCH_FOLDED_VARIABLE];
  await getDb().delete(peopleSearchBackfills);
  await closePostgres();
});

beforeEach(async () => {
  delete process.env[PEOPLE_SEARCH_FOLDED_VARIABLE];
  await getDb().delete(peopleSearchBackfills);
  resetPeopleSearchModeForTests();
  jest.clearAllMocks();
});

const set = (value: string) => {
  process.env[PEOPLE_SEARCH_FOLDED_VARIABLE] = value;
};

describe('peopleSearchPlan', () => {
  it.each(['', 'off', 'on', 'true', 'enforced'])(
    'serves the previous query when the switch reads %j, ready or not',
    async (value) => {
      await markPeopleSearchReady();
      set(value);

      expect(await peopleSearchPlan()).toEqual({ folded: false, shadow: false });
    },
  );

  it.each(['shadow', 'enforce'])(
    'serves the previous query under %s until the documents are ready',
    async (value) => {
      set(value);
      expect(await peopleSearchPlan()).toEqual({ folded: false, shadow: false });

      // A backfill that has started is not ready.
      await getDb()
        .insert(peopleSearchBackfills)
        .values({ foldVersion: PEOPLE_SEARCH_DOCUMENTS_VERSION });
      resetPeopleSearchModeForTests();
      expect(await peopleSearchPlan()).toEqual({ folded: false, shadow: false });
    },
  );

  it('serves the folded query under enforce once ready', async () => {
    await markPeopleSearchReady();
    set('enforce');

    expect(await peopleSearchPlan()).toEqual({ folded: true, shadow: false });
  });

  it('serves the previous query and shadows the folded one under shadow once ready', async () => {
    await markPeopleSearchReady();
    set('SHADOW');

    expect(await peopleSearchPlan()).toEqual({ folded: false, shadow: true });
  });

  it.each([0, 1])('does not take version %i documents for its own', async (version) => {
    await getDb()
      .insert(peopleSearchBackfills)
      .values({ foldVersion: version, readyAt: new Date() });
    set('enforce');

    expect(await peopleSearchPlan()).toEqual({ folded: false, shadow: false });
  });

  it('serves the previous query, and logs no statement, when readiness cannot be read', async () => {
    await markPeopleSearchReady();
    set('enforce');
    const select = jest.spyOn(getDb(), 'select').mockImplementationOnce(() => {
      throw new Error('Failed query: select params: x', {
        cause: new Error('connection refused'),
      });
    });

    expect(await peopleSearchPlan()).toEqual({ folded: false, shadow: false });

    expect(logger.warn).toHaveBeenCalledWith(
      'Could not read people-search readiness; serving the previous query',
      { error: 'connection refused', sqlState: undefined },
    );
    select.mockRestore();
  });
});

describe('shadow comparisons', () => {
  const comparison = (folded: () => Promise<string[]>) => ({
    surface: 'profiles' as const,
    termLength: 4,
    served: { ids: ['a', 'b'], ms: 12 },
    folded,
  });

  it('logs how the folded page differs, without the term', async () => {
    await compareFoldedPeopleSearch(comparison(async () => ['b', 'c', 'd']));

    expect(info).toHaveBeenCalledWith(
      'peopleSearch.shadow',
      expect.objectContaining({
        surface: 'profiles',
        termLength: 4,
        servedCount: 2,
        foldedCount: 3,
        onlyServed: 1,
        onlyFolded: 2,
        sameOrder: false,
      }),
    );
  });

  /** A real failed query that was given the searched term. */
  const failedSearch = async (term: string) => {
    await getDb().execute(sql`select 1 from no_such_table where name = ${term}`);
    return [];
  };

  it('logs why a folded query failed, never what was searched', async () => {
    await expect(failedSearch('Facu D\u00edaz')).rejects.toThrow('Facu D\u00edaz');

    await compareFoldedPeopleSearch(comparison(() => failedSearch('Facu D\u00edaz')));

    expect(logger.warn).toHaveBeenCalledWith('peopleSearch.shadow.failed', {
      surface: 'profiles',
      error: 'relation "no_such_table" does not exist',
      sqlState: '42P01',
    });
    expect(JSON.stringify(jest.mocked(logger.warn).mock.calls)).not.toContain('Facu');
  });

  it('names only the kind of an error with nothing underneath', async () => {
    await compareFoldedPeopleSearch(
      comparison(async () => Promise.reject(new TypeError('params: Facu'))),
    );

    expect(logger.warn).toHaveBeenCalledWith('peopleSearch.shadow.failed', {
      surface: 'profiles',
      error: 'TypeError',
      sqlState: undefined,
    });
  });

  it('never fails the caller', async () => {
    await expect(
      compareFoldedPeopleSearch(comparison(async () => Promise.reject(new Error('no')))),
    ).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('is sampled', async () => {
    const folded = jest.fn(async () => []);

    await compareFoldedPeopleSearch(comparison(folded));
    await compareFoldedPeopleSearch(comparison(folded));

    expect(folded).toHaveBeenCalledTimes(1);
  });

  it('answers with the previous page without waiting for the folded one', async () => {
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const page = jest.fn(async (folded: boolean) => {
      if (folded) await slow;
      return [{ id: folded ? 'new' : 'old' }];
    });

    const rows = await servePeopleSearch({
      surface: 'users',
      term: 'facu',
      plan: { folded: false, shadow: true },
      page,
    });

    expect(rows).toEqual([{ id: 'old' }]);
    expect(page).toHaveBeenCalledWith(true);
    release();
  });

  it('runs one page and no comparison otherwise', async () => {
    const page = jest.fn(async () => [{ id: 'x' }]);

    await servePeopleSearch({
      surface: 'search',
      term: 'facu',
      plan: { folded: true, shadow: false },
      page,
    });

    expect(page.mock.calls).toEqual([[true]]);
  });
});
