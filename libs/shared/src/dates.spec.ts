import { afterEach, describe, expect, it } from 'vitest';
import { addDays, daysBetween, IsoDate, localDay } from './dates';

const TZ = process.env['TZ'];
afterEach(() => {
  if (TZ === undefined) delete process.env['TZ'];
  else process.env['TZ'] = TZ;
});

describe('IsoDate', () => {
  it('takes a real calendar date as YYYY-MM-DD', () => {
    for (const d of ['2026-11-25', '2024-02-29', '2026-12-31', '2026-01-01', '2000-01-01', '2100-12-31']) expect(IsoDate.safeParse(d).success).toBe(true);
  });

  it('refuses a year outside 2000-2100, such as a half-typed 0026', () => {
    for (const d of ['0026-11-25', '0202-11-25', '1999-12-31', '2101-01-01', '9999-12-31']) expect(IsoDate.safeParse(d).success, d).toBe(false);
  });

  it('refuses another shape or a day that does not exist', () => {
    for (const d of ['2026-11-5', '2026/11/25', '2026-11-25T00:00:00Z', ' 2026-11-25', '2026-13-01', '2026-00-10', '2026-02-29', '2026-04-31', '2026-11-00', 'tomorrow', '']) {
      expect(IsoDate.safeParse(d).success, d).toBe(false);
    }
  });
});

describe('addDays', () => {
  it('rolls over the end of a month, a leap February and the year', () => {
    expect(addDays('2026-11-28', 3)).toBe('2026-12-01');
    expect(addDays('2024-02-27', 3)).toBe('2024-03-01');
    expect(addDays('2026-02-27', 3)).toBe('2026-03-02');
    expect(addDays('2026-12-29', 7)).toBe('2027-01-05');
    expect(addDays('2026-12-25', 14)).toBe('2027-01-08');
    expect(addDays('2027-01-03', -7)).toBe('2026-12-27');
  });

  it('counts calendar days across a daylight-saving change', () => {
    process.env['TZ'] = 'America/New_York';
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08');
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
    expect(addDays('2026-10-31', 7)).toBe('2026-11-07');
  });
});

describe('daysBetween', () => {
  it('whole calendar days from the first date to the second', () => {
    expect(daysBetween('2026-11-22', '2026-11-22')).toBe(0);
    expect(daysBetween('2026-11-19', '2026-11-22')).toBe(3);
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
    expect(daysBetween('2026-11-25', '2026-11-22')).toBe(-3);
    process.env['TZ'] = 'America/New_York';
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2);
  });
});

describe('localDay', () => {
  it('is the calendar day in the local timezone, not in UTC', () => {
    const instant = new Date('2026-11-22T03:30:00Z');
    process.env['TZ'] = 'America/Los_Angeles';
    expect(localDay(instant)).toBe('2026-11-21');
    process.env['TZ'] = 'Asia/Tokyo';
    expect(localDay(instant)).toBe('2026-11-22');
    process.env['TZ'] = 'UTC';
    expect(localDay(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12-31');
    process.env['TZ'] = 'Pacific/Kiritimati';
    expect(localDay(new Date('2026-12-31T23:59:59Z'))).toBe('2027-01-01');
  });
});
