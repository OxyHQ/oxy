import { businessDaysAfter, federalHolidays, isBusinessDay } from '../businessDays';

const day = (iso: string) => new Date(`${iso}T12:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

describe('federal holidays', () => {
  it('computes the 2026 holidays from their rules', () => {
    expect(federalHolidays(2026).map(iso)).toEqual([
      '2026-01-01',
      '2026-01-19', // MLK, 3rd Monday
      '2026-02-16', // Presidents, 3rd Monday
      '2026-05-25', // Memorial, last Monday
      '2026-06-19', // Juneteenth, a Friday
      '2026-07-03', // Independence Day falls on a Saturday: observed Friday
      '2026-09-07', // Labor, 1st Monday
      '2026-10-12', // Columbus, 2nd Monday
      '2026-11-11', // Veterans, a Wednesday
      '2026-11-26', // Thanksgiving, 4th Thursday
      '2026-12-25', // Christmas, a Friday
    ]);
  });

  it('observes a Sunday holiday on the Monday', () => {
    // 2027-07-04 is a Sunday.
    expect(federalHolidays(2027).map(iso)).toContain('2027-07-05');
  });
});

describe('isBusinessDay', () => {
  it('is Monday to Friday except holidays', () => {
    expect(isBusinessDay(day('2026-12-14'))).toBe(true); // Monday
    expect(isBusinessDay(day('2026-12-19'))).toBe(false); // Saturday
    expect(isBusinessDay(day('2026-12-20'))).toBe(false); // Sunday
    expect(isBusinessDay(day('2026-12-25'))).toBe(false); // Christmas
  });
});

describe('businessDaysAfter', () => {
  it('counts ten business days over a weekend', () => {
    // Monday 2026-12-07 + 10 business days = Monday 2026-12-21.
    expect(iso(businessDaysAfter(day('2026-12-07'), 10))).toBe('2026-12-21');
  });

  it('skips a holiday', () => {
    // Monday 2026-12-14 + 10: 15,16,17,18 | 21,22,23,24 | (25 is Christmas) 28, 29 → Tuesday 2026-12-29.
    expect(iso(businessDaysAfter(day('2026-12-14'), 10))).toBe('2026-12-29');
  });

  it('counts from the next business day for a weekend receipt and keeps the time of day', () => {
    const received = new Date('2026-12-12T08:30:15.000Z'); // Saturday
    const due = businessDaysAfter(received, 10);
    expect(due.toISOString()).toBe('2026-12-28T08:30:15.000Z');
    expect(businessDaysAfter(received, 14) > due).toBe(true);
  });

  it('is zero days later for zero', () => {
    const at = day('2026-12-14');
    expect(businessDaysAfter(at, 0).getTime()).toBe(at.getTime());
  });

  it('puts the latest date after the earliest by exactly four business days', () => {
    const received = day('2026-03-02');
    const min = businessDaysAfter(received, 10);
    const max = businessDaysAfter(received, 14);
    expect(iso(min)).toBe('2026-03-16');
    expect(iso(max)).toBe('2026-03-20');
  });
});
