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

/**
 * `PEOPLE_SEARCH_BACKFILL_BLOCKED_UTC` — times at which the backfill starts no
 * batch, on top of {@link BUILT_IN_BLOCKED_WINDOWS}. A comma-separated list of
 * UTC windows, each either daily (`13:00-21:00`, which may cross midnight) or
 * one-off (`2026-12-05T02:00Z/2026-12-05T07:00Z`). The start is inside a window
 * and the end is not. For an off-peak-only run, block the rest of the day.
 */
export const PEOPLE_SEARCH_BACKFILL_BLOCKED_VARIABLE = 'PEOPLE_SEARCH_BACKFILL_BLOCKED_UTC';

/**
 * Heavy work planned on the database this service shares with others. Each one
 * stops applying by itself.
 *
 * - 2026-11-30, 02:00-07:00 UTC: another team's run. It opens a minute early, so
 *   a batch started before it has ended when it begins.
 */
const BUILT_IN_BLOCKED_WINDOWS = ['2026-11-30T01:59Z/2026-11-30T07:00Z'] as const;

const DAILY_WINDOW = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/;

/** Whether `now` is inside the window, or nothing when it cannot be read. */
function insideWindow(window: string, now: Date): boolean | undefined {
  const daily = DAILY_WINDOW.exec(window);
  if (daily) {
    const [from, to] = [
      Number(daily[1]) * 60 + Number(daily[2]),
      Number(daily[3]) * 60 + Number(daily[4]),
    ];
    if (from === to) return undefined;
    const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
    return from < to ? minute >= from && minute < to : minute >= from || minute < to;
  }
  const ends = window.split('/');
  if (ends.length !== 2 || !ends.every((end) => INSTANT.test(end))) return undefined;
  const [from, to] = ends.map((end) => Date.parse(end));
  if (!(from < to)) return undefined;
  return now.getTime() >= from && now.getTime() < to;
}

/**
 * Whether the backfill may not start a batch now. A configured window that
 * cannot be read blocks at all times, and is reported.
 */
export function peopleSearchBackfillBlocked(now: Date = new Date()): boolean {
  const configured = (process.env[PEOPLE_SEARCH_BACKFILL_BLOCKED_VARIABLE] ?? '')
    .toUpperCase()
    .split(',')
    .map((window) => window.trim())
    .filter((window) => window !== '');
  let blocked = false;
  for (const window of [...BUILT_IN_BLOCKED_WINDOWS, ...configured]) {
    const inside = insideWindow(window, now);
    if (inside === undefined) {
      reportUnreadable(
        PEOPLE_SEARCH_BACKFILL_BLOCKED_VARIABLE,
        window,
        'HH:MM-HH:MM or YYYY-MM-DDTHH:MMZ/YYYY-MM-DDTHH:MMZ, comma separated',
      );
    }
    blocked ||= inside ?? true;
  }
  return blocked;
}

/**
 * `PEOPLE_SEARCH_FOLDED` — which query people search serves.
 *
 * ```text
 * (unset) | off   the previous query over `users`.
 * shadow          the previous query; a sample also runs the folded one and logs the difference.
 * enforce         the folded query, once the backfill has marked the documents ready.
 * ```
 */
export const PEOPLE_SEARCH_FOLDED_VARIABLE = 'PEOPLE_SEARCH_FOLDED';

export type PeopleSearchFoldedRollout = 'off' | 'shadow' | 'enforce';

export function peopleSearchFoldedRollout(): PeopleSearchFoldedRollout {
  const value = read(PEOPLE_SEARCH_FOLDED_VARIABLE);
  if (value === 'shadow' || value === 'enforce') return value;
  if (value !== '' && value !== 'off') {
    reportUnreadable(PEOPLE_SEARCH_FOLDED_VARIABLE, value, 'off | shadow | enforce');
  }
  return 'off';
}
