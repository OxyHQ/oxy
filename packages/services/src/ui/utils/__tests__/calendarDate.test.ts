import {
  birthDateChoices,
  calendarDateOf,
  calendarPartOrder,
  calendarPartsOf,
  withCalendarPart,
} from '../calendarDate';

const TODAY = new Date(2027, 0, 2);

describe('calendarPartsOf / calendarDateOf', () => {
  it('round-trips a calendar date, whatever the zone', () => {
    expect(calendarPartsOf('2012-01-05')).toEqual({ year: 2012, month: 1, day: 5 });
    expect(calendarDateOf({ year: 2012, month: 1, day: 5 })).toBe('2012-01-05');
    expect(calendarPartsOf('2008-02-29')).toEqual({ year: 2008, month: 2, day: 29 });
  });

  it('reads nothing from an empty, malformed or impossible date', () => {
    for (const value of ['', null, undefined, '5 January 2012', '2012-13-01', '2011-02-29']) {
      expect(calendarPartsOf(value)).toBeNull();
    }
  });

  it('is no date until all three are chosen', () => {
    expect(calendarDateOf({})).toBe('');
    expect(calendarDateOf({ year: 1995, month: 6 })).toBe('');
  });
});

describe('withCalendarPart', () => {
  it('drops a day the new month or year does not have, and keeps the rest', () => {
    const january31 = { year: 1996, month: 1, day: 31 };
    expect(withCalendarPart(january31, 'month', 4, TODAY)).toEqual({ year: 1996, month: 4 });
    const leapDay = { year: 1996, month: 2, day: 29 };
    expect(withCalendarPart(leapDay, 'year', 1995, TODAY)).toEqual({ year: 1995, month: 2 });
  });

  it('never leaves a date in the future', () => {
    expect(withCalendarPart({ month: 6, day: 1 }, 'year', 2027, TODAY)).toEqual({
      year: 2027,
      day: 1,
    });
    expect(withCalendarPart({ year: 2027, day: 20 }, 'month', 1, TODAY)).toEqual({
      year: 2027,
      month: 1,
    });
  });
});

describe('birthDateChoices', () => {
  const choices = (parts = {}) => birthDateChoices(parts, { minYear: 1900, today: TODAY }, 'en-US');

  it('offers every year at once, newest first', () => {
    const years = choices().year.map((choice) => choice.value);
    expect(years).toHaveLength(128);
    expect([years[0], years[32], years.at(-1)]).toEqual(['2027', '1995', '1900']);
  });

  it('offers 29 February until a year without one is chosen', () => {
    expect(choices({ month: 2 }).day).toHaveLength(29);
    expect(choices({ month: 2, year: 1995 }).day).toHaveLength(28);
  });

  it('stops at today', () => {
    expect(choices({ year: 2027 }).month.map((choice) => choice.label)).toEqual(['January']);
    expect(choices({ year: 2027, month: 1 }).day).toHaveLength(2);
  });
});

describe('calendarPartOrder', () => {
  it('follows the locale', () => {
    expect(calendarPartOrder('en-US')).toEqual(['month', 'day', 'year']);
    expect(calendarPartOrder('es-ES')).toEqual(['day', 'month', 'year']);
    expect(calendarPartOrder('ja-JP')).toEqual(['year', 'month', 'day']);
  });
});
