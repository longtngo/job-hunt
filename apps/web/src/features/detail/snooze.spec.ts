import { afterEach, describe, expect, it } from 'vitest';
import { inHowLong, readLast, saveLast, shortWake, snoozeBody, untilFor } from './snooze';

const MIN = 60_000, HOUR = 60 * MIN;
const at = (ms: number) => inHowLong(new Date(1_000_000 + ms), 1_000_000);

describe('inHowLong', () => {
  it('minutes under an hour, never below 1', () => {
    expect([at(5 * MIN), at(59 * MIN), at(59 * MIN + 59_000), at(10_000)]).toEqual(['in 5 min', 'in 59 min', 'in 59 min', 'in 1 min']);
  });
  it('whole hours (floor) from an hour up to 2 days', () => {
    expect([at(HOUR), at(90 * MIN), at(47 * HOUR + 59 * MIN)]).toEqual(['in 1 h', 'in 1 h', 'in 47 h']);
  });
  it('whole days (floor) from 2 days', () => {
    expect([at(48 * HOUR), at(60 * HOUR), at(72 * HOUR), at(366 * 24 * HOUR)]).toEqual(['in 2 d', 'in 2 d', 'in 3 d', 'in 366 d']);
  });
});

describe('shortWake', () => {
  // Built and read locally, so these strings hold in every timezone (probed: UTC, New_York, Berlin, Tokyo, Auckland, Santiago, Lord_Howe, Chicago).
  // ponytail: one `now`, in a week with no daylight-saving switch in any probed zone; a window that crosses one is not covered. Upgrade: a second `now` in early March.
  const NOW = new Date(2026, 11, 17, 10, 0).getTime();
  const wake = (ms: number) => shortWake(new Date(NOW + ms), NOW);
  it('the bare weekday up to 6 days out, the month and day from 6 days', () => {
    expect([wake(144 * HOUR - 1), wake(144 * HOUR)]).toEqual(['Wed 9:59 AM', 'Wed, Dec 23 10:00 AM']);
  });
});

describe('no wake date', () => {
  afterEach(() => localStorage.clear());
  it('untilFor(forever) is null; a timed key is now plus its span', () => {
    const now = new Date(1_000_000);
    expect(untilFor('forever', now)).toBeNull();
    expect(untilFor('3h', now)!.getTime()).toBe(1_000_000 + 3 * HOUR);
  });
  it('snoozeBody sends exactly one of a time or snoozeForever', () => {
    const d = new Date(1_000_000);
    expect(snoozeBody(null)).toEqual({ snoozeForever: true });
    expect(snoozeBody(d)).toEqual({ snoozeUntil: d.toISOString() });
  });
  it('picking forever is not saved as the last choice', () => {
    saveLast('3h');
    saveLast('forever');
    expect(readLast()).toBe('3h');
    expect(localStorage.getItem('jh.snoozeLast')).toBe('"3h"');
  });
});
