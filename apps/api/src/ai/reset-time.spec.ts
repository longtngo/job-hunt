import { describe, expect, it } from 'vitest';
import { retryAt } from './reset-time';

// Every expected time is worked out by hand from the zone's own clock at `now`: read the hour and minute the zone shows, take the
// minutes to the message's clock (wrapping past midnight), add 2 minutes, and cap at 6 hours. Nothing here runs the function's math.
const at = (iso: string) => Date.parse(iso);
const shown = (ms: number) => new Date(ms).toISOString();
const LIMIT = 'You\'ve hit your weekly limit · resets 12am (America/Chicago)';

describe('retryAt', () => {
  it('12am asked at 22:00 in Chicago waits the 2 hours to midnight, plus 2 minutes', () => {
    // Chicago is UTC-6 in December: 04:00Z is 22:00 there. The next 00:00 is 06:00Z.
    expect(shown(retryAt(LIMIT, at('2026-12-30T04:00:00Z')))).toBe('2026-12-30T06:02:00.000Z');
  });

  it('a clock with minutes and pm, asked at a minute that is not zero', () => {
    // 18:10Z is 12:10 in Chicago; 3:30pm is 21:30Z, so 200 minutes of waiting.
    expect(shown(retryAt('You\'ve hit your weekly limit · resets 3:30pm (America/Chicago)', at('2026-12-30T18:10:00Z')))).toBe('2026-12-30T21:32:00.000Z');
  });

  it('a zone whose date differs from UTC\'s is read in its own zone', () => {
    // 20:00Z is 05:00 on the 31st in Tokyo (UTC+9); 6am is 21:00Z the same day.
    expect(shown(retryAt('You\'ve hit your weekly limit · resets 6am (Asia/Tokyo)', at('2026-12-30T20:00:00Z')))).toBe('2026-12-30T21:02:00.000Z');
  });

  it('12pm is noon, and the message\'s own minute waits nothing but the 2 minutes', () => {
    // 18:00Z is 12:00 in Chicago: 12pm is now, so only the slack is left.
    expect(shown(retryAt('You\'ve hit your weekly limit · resets 12pm (America/Chicago)', at('2026-12-30T18:00:00Z')))).toBe('2026-12-30T18:02:00.000Z');
  });

  it('asked in the reset\'s own minute, the wait is 0 and not a whole day', () => {
    // 06:00Z is 00:00 in Chicago, so 12am is now: the wrap must give 0 minutes, not 1440.
    expect(shown(retryAt(LIMIT, at('2026-12-30T06:00:00Z')))).toBe('2026-12-30T06:02:00.000Z');
  });

  it('asked one minute after the reset: the clock has just passed, so the next try is in an hour, not at the next day\'s reset', () => {
    // 06:01Z is 00:01 in Chicago: the next 12am is 1439 minutes away.
    expect(shown(retryAt(LIMIT, at('2026-12-30T06:01:00Z')))).toBe('2026-12-30T07:01:00.000Z');
  });

  it('a reset 8 hours away waits 6: the message may be misread', () => {
    // 22:00Z is 16:00 in Chicago, 8 hours before 12am.
    expect(shown(retryAt(LIMIT, at('2026-12-30T22:00:00Z')))).toBe('2026-12-31T04:00:00.000Z');
  });

  it('a month\'s name that is only a word ("may") is no date', () => {
    // 04:00Z is 22:00 in Chicago, as in the first test.
    expect(shown(retryAt(`${LIMIT}. You may upgrade to go on.`, at('2026-12-30T04:00:00Z')))).toBe('2026-12-30T06:02:00.000Z');
  });

  it('a reset named by date is 6 hours away, not the clock in the message', () => {
    // 18:00Z is 12:00 in Chicago, so 3pm is 3 hours away: reading the clock instead of the date would answer 21:02Z, not the cap.
    expect(shown(retryAt('You\'ve hit your weekly limit · resets Jan 2, 3pm (America/Chicago)', at('2026-12-30T18:00:00Z')))).toBe('2026-12-31T00:00:00.000Z');
  });

  it.each([
    ['no reset named at all', 'You\'ve hit your weekly limit'],
    ['a reset with no clock and no zone', 'You\'ve hit your weekly limit · resets tomorrow'],
    ['a zone Intl does not know', 'You\'ve hit your weekly limit · resets 12am (Nowhere/Land)'],
    ['an hour past 12', 'You\'ve hit your weekly limit · resets 13pm (America/Chicago)'],
    ['a minute past 59', 'You\'ve hit your weekly limit · resets 5:75pm (America/Chicago)'],
  ])('%s: an hour, never a throw', (_name, message) => {
    expect(shown(retryAt(message, at('2026-12-30T06:00:00Z')))).toBe('2026-12-30T07:00:00.000Z');
  });
});

describe('retryAt across a daylight-saving change', () => {
  // The zone's clock is read as it stands at `now`, so on the two days a year the clocks move the answer is an hour out. Accepted:
  // the try is one hour late or one hour early, and an early one only costs a page.
  it('spring forward: asked at 01:00 in Chicago for 4am, an hour late', () => {
    // 2027-03-14T07:00Z is 01:00 CST; the clocks go forward at 08:00Z, so 4am is 04:00 CDT = 09:00Z. The function waits 3 hours.
    expect(shown(retryAt('You\'ve hit your weekly limit · resets 4am (America/Chicago)', at('2027-03-14T07:00:00Z')))).toBe('2027-03-14T10:02:00.000Z');
  });

  it('fall back: asked at 00:00 in Chicago for 4am, an hour early', () => {
    // 2026-11-01T05:00Z is 00:00 CDT; the clocks go back at 07:00Z, so 4am is 04:00 CST = 10:00Z. The function waits 4 hours.
    expect(shown(retryAt('You\'ve hit your weekly limit · resets 4am (America/Chicago)', at('2026-11-01T05:00:00Z')))).toBe('2026-11-01T09:02:00.000Z');
  });

  it('the early try is refused, and asking again in the new offset gives the right time', () => {
    // 2026-11-01T09:02Z is 03:02 CST (after the clocks went back): 58 minutes to 4am, so 10:02Z, past the real 10:00Z reset.
    expect(shown(retryAt('You\'ve hit your weekly limit · resets 4am (America/Chicago)', at('2026-11-01T09:02:00Z')))).toBe('2026-11-01T10:02:00.000Z');
  });
});
