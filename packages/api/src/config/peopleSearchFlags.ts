/**
 * The operating policy of folded people search: when the backfill may run and
 * which query people search serves. Both are decided in code, not by the
 * environment; changing one is a reviewed change to this file.
 */

/**
 * The daily UTC windows (`HH:MM-HH:MM`, which may cross midnight) in which the
 * backfill starts no batch. The start is inside a window and the end is not.
 * `06:00-02:00` leaves 02:00-06:00 UTC, the off-peak hours, for the work. The
 * backfill keeps its progress in the state row, so it resumes where it stopped.
 */
export const PEOPLE_SEARCH_BACKFILL_BLOCKED_WINDOWS: readonly string[] = ['06:00-02:00'];

const DAILY_WINDOW = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

/** Whether `now` is inside the window, or nothing when it cannot be read. */
function insideWindow(window: string, now: Date): boolean | undefined {
  const daily = DAILY_WINDOW.exec(window);
  if (!daily) return undefined;
  const [from, to] = [
    Number(daily[1]) * 60 + Number(daily[2]),
    Number(daily[3]) * 60 + Number(daily[4]),
  ];
  if (from === to) return undefined;
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
  return from < to ? minute >= from && minute < to : minute >= from || minute < to;
}

/**
 * Whether the backfill may not start a batch now. A window that cannot be read
 * blocks at all times.
 */
export function peopleSearchBackfillBlocked(
  now: Date = new Date(),
  windows: readonly string[] = PEOPLE_SEARCH_BACKFILL_BLOCKED_WINDOWS,
): boolean {
  return windows.some((window) => insideWindow(window, now) ?? true);
}

/**
 * Which query people search serves.
 *
 * ```text
 * off      the previous query over `users`.
 * shadow   the previous query; a sample also runs the folded one and logs the difference.
 * enforce  the folded query, once the backfill has marked the documents ready.
 * ```
 */
export type PeopleSearchFoldedRollout = 'off' | 'shadow' | 'enforce';

let foldedRollout: PeopleSearchFoldedRollout = 'off';

export function peopleSearchFoldedRollout(): PeopleSearchFoldedRollout {
  return foldedRollout;
}

/** Tests only: serve another query. Production changes the default above. */
export function setPeopleSearchFoldedRolloutForTests(rollout: PeopleSearchFoldedRollout): void {
  foldedRollout = rollout;
}
