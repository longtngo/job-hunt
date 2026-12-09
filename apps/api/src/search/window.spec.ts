import { describe, expect, it } from 'vitest';
import { FIRST_RUN_WINDOW_MS, computeWindow, roundUpFilter } from './window';

const H = 3_600_000;
const NOW = new Date(Date.UTC(2026, 11, 6, 12, 0, 0));

describe('FIRST_RUN_WINDOW_MS', () => {
  it('is 48 hours', () => {
    expect(FIRST_RUN_WINDOW_MS).toBe(48 * H);
  });
});

describe('computeWindow', () => {
  it('(a) first run: no done run -> now - 48h', () => {
    const r = computeWindow({ lastDoneStartedAt: null, everyHours: 24, now: NOW });
    expect(r.windowStart.getTime()).toBe(NOW.getTime() - FIRST_RUN_WINDOW_MS);
  });

  it('(b) 24h schedule, anchor 30h ago -> windowStart = anchor - one 24h overlap period', () => {
    const anchor = new Date(NOW.getTime() - 30 * H);
    const r = computeWindow({ lastDoneStartedAt: anchor, everyHours: 24, now: NOW });
    expect(r.windowStart.getTime()).toBe(anchor.getTime() - 24 * H);
  });

  it('(c) manual-only (everyHours null): windowStart = anchor exactly, zero overlap', () => {
    const anchor = new Date(NOW.getTime() - 30 * H);
    const r = computeWindow({ lastDoneStartedAt: anchor, everyHours: null, now: NOW });
    expect(r.windowStart.getTime()).toBe(anchor.getTime());
  });

  it('(d) clock stepped back: anchor in the future -> treated as first run, now - 48h', () => {
    const future = new Date(NOW.getTime() + 5 * H);
    const r = computeWindow({ lastDoneStartedAt: future, everyHours: null, now: NOW });
    expect(r.windowStart.getTime()).toBe(NOW.getTime() - FIRST_RUN_WINDOW_MS);
    expect(r.windowStart.getTime()).toBeLessThanOrEqual(NOW.getTime());
  });

  it('(d2) clock stepped back on a schedule: computed start still in the future -> guard fires', () => {
    const future = new Date(NOW.getTime() + 10 * H);
    const r = computeWindow({ lastDoneStartedAt: future, everyHours: 1, now: NOW });
    expect(r.windowStart.getTime()).toBe(NOW.getTime() - FIRST_RUN_WINDOW_MS);
  });

  // m5: a non-finite everyHours (NaN) slips past the clock-back guard - every NaN comparison is false - so
  // windowStart comes back Invalid Date. Unreachable from the DB-typed column (12|24|72|168 or null); this arm
  // pins the CURRENT behaviour: the Invalid Date fails loudly at the first toISOString() (the run-row insert
  // inside start()'s transaction - the RangeError rolls it back, no run row) instead of reaching the prompt as
  // a plausible-looking window. The sweep below would reject NaN
  // (its <= assertion is false for NaN too), so the guard shape stays as-is on purpose.
  it('(d3) NaN everyHours: guard comparison false -> Invalid Date windowStart (pinned, unreachable from the DB column)', () => {
    const anchor = new Date(NOW.getTime() - 30 * H);
    const r = computeWindow({ lastDoneStartedAt: anchor, everyHours: Number.NaN, now: NOW });
    expect(Number.isNaN(r.windowStart.getTime())).toBe(true);
  });

  it('never returns a windowStart after now, across all input classes', () => {
    const cases = [
      { lastDoneStartedAt: null, everyHours: 24, now: NOW },
      { lastDoneStartedAt: NOW, everyHours: 24, now: NOW },
      { lastDoneStartedAt: NOW, everyHours: null, now: NOW },
      { lastDoneStartedAt: new Date(NOW.getTime() + H), everyHours: null, now: NOW },
      { lastDoneStartedAt: new Date(NOW.getTime() - 100 * H), everyHours: 24, now: NOW },
      { lastDoneStartedAt: new Date(NOW.getTime() + 10 * H), everyHours: -1, now: NOW }, // hostile: negative period
    ];
    for (const c of cases) {
      expect(computeWindow(c).windowStart.getTime()).toBeLessThanOrEqual(NOW.getTime());
    }
  });
});

describe('roundUpFilter', () => {
  it('(e) picks the smallest option >= span', () => {
    expect(roundUpFilter(30 * H, [24 * H, 168 * H])).toBe(168 * H);
  });

  it('span exactly equal to an option picks that option (>= is inclusive)', () => {
    expect(roundUpFilter(24 * H, [24 * H, 168 * H])).toBe(24 * H);
  });

  it('picks the smallest of several eligible options, regardless of input order', () => {
    expect(roundUpFilter(12 * H, [168 * H, 24 * H])).toBe(24 * H);
  });

  it('(f) span larger than the largest option -> null', () => {
    expect(roundUpFilter(200 * H, [24 * H, 168 * H])).toBeNull();
  });

  it('empty options -> null, not Infinity', () => {
    expect(roundUpFilter(24 * H, [])).toBeNull();
  });
});
