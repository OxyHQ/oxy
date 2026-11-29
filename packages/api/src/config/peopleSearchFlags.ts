/**
 * The operator switches of folded people search. Read per call, so a task
 * restart is all a change needs. A value that cannot be read resolves to the
 * state that does nothing, and is reported once (as `rolloutFlags.ts` does).
 */

import { logger } from '../utils/logger';

/**
 * `PEOPLE_SEARCH_BACKFILL` — whether this task fills and verifies the
 * people-search documents. It runs by default; `off` pauses it, and it resumes
 * where it stopped when the variable is cleared.
 */
export const PEOPLE_SEARCH_BACKFILL_VARIABLE = 'PEOPLE_SEARCH_BACKFILL';

const reported = new Set<string>();

function reportUnreadable(variable: string, value: string, expected: string): void {
  const key = `${variable}=${value}`;
  if (reported.has(key)) return;
  reported.add(key);
  logger.error(
    'peopleSearch.flag.unreadable',
    new Error(`${variable} is set to a value this build cannot read; the safe state applies`),
    { variable, expected },
  );
}

function read(variable: string): string {
  return (process.env[variable] ?? '').trim().toLowerCase();
}

export function peopleSearchBackfillEnabled(): boolean {
  const value = read(PEOPLE_SEARCH_BACKFILL_VARIABLE);
  if (value === '' || value === 'on') return true;
  if (value !== 'off') {
    reportUnreadable(PEOPLE_SEARCH_BACKFILL_VARIABLE, value, 'on | off');
  }
  return false;
}
