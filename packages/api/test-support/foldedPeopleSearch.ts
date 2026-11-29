/**
 * Run an existing people-search suite over the folded query: import the suite,
 * then call this. The switch is on and the documents are marked ready, which they
 * are here, the triggers having written them for every row a test inserts.
 */

import { PEOPLE_SEARCH_FOLDED_VARIABLE } from '../src/config/peopleSearchFlags';
import { getDb } from '../src/config/postgres';
import { peopleSearchBackfills } from '../src/db/schema/peopleSearch';
import { PEOPLE_SEARCH_DOCUMENTS_VERSION } from '../src/db/schema/peopleSearchTriggers';
import { resetPeopleSearchModeForTests } from '../src/services/peopleSearchMode.service';

/** Mark this documents version's documents complete. Needs a connected database. */
export async function markPeopleSearchReady(): Promise<void> {
  await getDb()
    .insert(peopleSearchBackfills)
    .values({ foldVersion: PEOPLE_SEARCH_DOCUMENTS_VERSION, readyAt: new Date() })
    .onConflictDoUpdate({
      target: peopleSearchBackfills.foldVersion,
      set: { readyAt: new Date() },
    });
  resetPeopleSearchModeForTests();
}

/** Register after the suite's own hooks, which connect the database. */
export function serveFoldedPeopleSearch(): void {
  beforeAll(async () => {
    process.env[PEOPLE_SEARCH_FOLDED_VARIABLE] = 'enforce';
    await markPeopleSearchReady();
  });

  afterAll(() => {
    delete process.env[PEOPLE_SEARCH_FOLDED_VARIABLE];
    resetPeopleSearchModeForTests();
  });
}
