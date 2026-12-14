/**
 * Business days, for the statutory clock of a DMCA counter-notice (17 U.S.C.
 * § 512(g)(2)(C): the material is replaced "not less than 10, nor more than 14,
 * business days following receipt of the counter notice").
 *
 * A business day is Monday to Friday in UTC that is not a United States federal
 * holiday. Holidays are computed from their rules (nothing to maintain), with
 * the federal observance when one falls on a weekend (Saturday → Friday, Sunday
 * → Monday). Counting a holiday as a business day would restore content EARLIER
 * than the statute allows, which is the direction that costs the claimant their
 * window; counting a weekday that is a holiday as a non-business day only ever
 * errs toward the owner by a day, inside the 10–14 range.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDate(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month, day));
}

/** The `n`th (1-based) weekday `dow` (0 = Sunday) of `month` in `year`. */
function nthWeekday(year: number, month: number, dow: number, n: number): Date {
  const first = utcDate(year, month, 1);
  const offset = (dow - first.getUTCDay() + 7) % 7;
  return utcDate(year, month, 1 + offset + (n - 1) * 7);
}

/** The last weekday `dow` of `month` in `year`. */
function lastWeekday(year: number, month: number, dow: number): Date {
  const last = utcDate(year, month + 1, 0);
  const offset = (last.getUTCDay() - dow + 7) % 7;
  return utcDate(year, month, last.getUTCDate() - offset);
}

/** A fixed-date holiday as the federal government observes it. */
function observed(year: number, month: number, day: number): Date {
  const date = utcDate(year, month, day);
  if (date.getUTCDay() === 6) return new Date(date.getTime() - DAY_MS);
  if (date.getUTCDay() === 0) return new Date(date.getTime() + DAY_MS);
  return date;
}

/** The federal holidays that are observed on a date in `year` (UTC midnight timestamps). */
export function federalHolidays(year: number): Date[] {
  return [
    observed(year, 0, 1), // New Year's Day
    nthWeekday(year, 0, 1, 3), // Birthday of Martin Luther King, Jr.
    nthWeekday(year, 1, 1, 3), // Washington's Birthday
    lastWeekday(year, 4, 1), // Memorial Day
    observed(year, 5, 19), // Juneteenth
    observed(year, 6, 4), // Independence Day
    nthWeekday(year, 8, 1, 1), // Labor Day
    nthWeekday(year, 9, 1, 2), // Columbus Day
    observed(year, 10, 11), // Veterans Day
    nthWeekday(year, 10, 4, 4), // Thanksgiving Day
    observed(year, 11, 25), // Christmas Day
  ];
}

function dayKey(date: Date): number {
  return Math.floor(date.getTime() / DAY_MS);
}

const holidayCache = new Map<number, Set<number>>();

function holidayKeys(year: number): Set<number> {
  let keys = holidayCache.get(year);
  if (!keys) {
    keys = new Set(federalHolidays(year).map(dayKey));
    holidayCache.set(year, keys);
  }
  return keys;
}

/** Whether `date` (a UTC day) is a business day. */
export function isBusinessDay(date: Date): boolean {
  const dow = date.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const key = dayKey(date);
  const year = date.getUTCFullYear();
  return !holidayKeys(year).has(key) && !holidayKeys(year + 1).has(key);
}

/**
 * The moment `days` business days after `from`: the same time of day, on the
 * `days`th business day that follows `from`'s own date. `from` need not itself
 * be a business day (a notice received on a Saturday counts from Monday).
 */
export function businessDaysAfter(from: Date, days: number): Date {
  let remaining = days;
  let cursor = from.getTime();
  while (remaining > 0) {
    cursor += DAY_MS;
    if (isBusinessDay(new Date(cursor))) remaining -= 1;
  }
  return new Date(cursor);
}
