/**
 * A calendar date with no time of day (`YYYY-MM-DD`), as the year, month and
 * day a person chooses one at a time.
 *
 * Calendar components on purpose, never an instant: `toISOString()` would shift
 * the day for anyone east or west of UTC at the wrong hour. "Today" is read in
 * the device's own zone.
 */

export type CalendarDatePart = 'day' | 'month' | 'year';

/** What has been chosen of a date; `month` is 1 to 12. */
export type CalendarDateParts = Partial<Record<CalendarDatePart, number>>;

export interface CalendarChoice {
  value: string;
  label: string;
}

/** The days of a month; February has 29 until a year says otherwise. */
function daysInMonth(month: number | undefined, year: number | undefined): number {
  if (month === undefined) return 31;
  // Day 0 of the next month is this month's last. 2000 is a leap year.
  return new Date(year ?? 2000, month, 0).getDate();
}

/** The parts of an ISO calendar date, or `null` for anything else. */
export function calendarPartsOf(
  value: string | null | undefined,
): Required<CalendarDateParts> | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(month, year)) return null;
  return { year, month, day };
}

/** The ISO calendar date of `parts`, or `''` while one is missing. */
export function calendarDateOf({ year, month, day }: CalendarDateParts): string {
  if (year === undefined || month === undefined || day === undefined) return '';
  return [
    String(year).padStart(4, '0'),
    String(month).padStart(2, '0'),
    String(day).padStart(2, '0'),
  ].join('-');
}

/** The last month and day offered: a date of birth is never in the future. */
function lastChoices(parts: CalendarDateParts, today: Date): { month: number; day: number } {
  const thisYear = parts.year === today.getFullYear();
  const thisMonth = thisYear && parts.month === today.getMonth() + 1;
  return {
    month: thisYear ? today.getMonth() + 1 : 12,
    day: thisMonth ? today.getDate() : daysInMonth(parts.month, parts.year),
  };
}

/**
 * `parts` with one of them chosen. A month or day the new choice rules out
 * (31 April, a month still to come) is dropped, never moved to another date
 * the person did not choose.
 */
export function withCalendarPart(
  parts: CalendarDateParts,
  part: CalendarDatePart,
  value: number,
  today: Date,
): CalendarDateParts {
  const next: CalendarDateParts = { ...parts, [part]: value };
  if (next.month !== undefined && next.month > lastChoices(next, today).month) delete next.month;
  if (next.day !== undefined && next.day > lastChoices(next, today).day) delete next.day;
  return next;
}

/** What each list offers, the years newest first. */
export function birthDateChoices(
  parts: CalendarDateParts,
  { minYear, today }: { minYear: number; today: Date },
  locale: string,
): Record<CalendarDatePart, CalendarChoice[]> {
  const last = lastChoices(parts, today);
  const number = new Intl.NumberFormat(locale, { useGrouping: false });
  // Gregorian, whatever the locale's own calendar (`ar-SA`'s is not).
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', calendar: 'gregory' });
  const upTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
  return {
    day: upTo(last.day).map((day) => ({ value: String(day), label: number.format(day) })),
    month: upTo(last.month).map((month) => ({
      value: String(month),
      label: monthName.format(new Date(2000, month - 1, 1)),
    })),
    year: upTo(today.getFullYear() - minYear + 1).map((offset) => {
      const year = today.getFullYear() - offset + 1;
      return { value: String(year), label: number.format(year) };
    }),
  };
}

/** The order `locale` writes a date in: day first, month first or year first. */
export function calendarPartOrder(locale: string): CalendarDatePart[] {
  const order = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    calendar: 'gregory',
  })
    .formatToParts(new Date(2000, 0, 1))
    .map((piece) => piece.type)
    .filter(
      (type): type is CalendarDatePart => type === 'day' || type === 'month' || type === 'year',
    );
  return order.length === 3 ? order : ['day', 'month', 'year'];
}
