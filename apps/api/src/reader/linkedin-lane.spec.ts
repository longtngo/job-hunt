import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LinkedinLane } from './linkedin-lane';
import { ReaderError } from './page-reader';

const S = 1000;
const T0 = 1_700_000_000_000;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

/** Lane on the fake clock; `rand` yields the gap fractions in order (0 -> 30 s, 1 -> 90 s). */
const lane = (...rand: number[]) => new LinkedinLane(() => Date.now(), () => rand.shift() ?? 0);

/**
 * Starts `n` navigations at once; each spends `setupMs` before its goto (a Chrome launch), then holds the page for
 * `holdMs`. Records goto times and peak concurrency.
 */
function navigate(l: LinkedinLane, n: number, holdMs: number, signal = new AbortController().signal, setupMs = 0) {
  const s = { starts: [] as number[], inFlight: 0, max: 0, settled: [] as PromiseSettledResult<number>[] };
  const all = Array.from({ length: n }, (_, i) =>
    l.withNavigation(async (markStart) => {
      if (setupMs) await new Promise((r) => setTimeout(r, setupMs));
      markStart();
      s.starts.push(Date.now());
      s.max = Math.max(s.max, ++s.inFlight);
      await new Promise((r) => setTimeout(r, holdMs));
      s.inFlight--;
      return i;
    }, signal),
  );
  const done = Promise.allSettled(all).then((r) => void s.settled.push(...r));
  return Object.assign(s, { done });
}

describe('I8 LinkedIn lane', () => {
  it.each([0, 0.5, 0.999])('boot at t: first canStart is never before t+30 s (gap fraction %s)', (r) => {
    const l = lane(r);
    expect(l.canStart(T0 + 30 * S - 1)).toBe(false);
    expect(l.waitMs(T0)).toBeGreaterThanOrEqual(30 * S);
    expect(l.waitMs(T0)).toBeLessThanOrEqual(90 * S);
  });

  it('gap fraction 0 -> canStart exactly at t+30 s; the largest fraction -> exactly at t+90 s', () => {
    expect(lane(0).canStart(T0 + 30 * S)).toBe(true);
    const l = lane(0.99999999); // Math.random() < 1
    expect(l.canStart(T0 + 90 * S - 1)).toBe(false);
    expect(l.canStart(T0 + 90 * S)).toBe(true);
  });

  it('3 navigations start >=30 s apart, first >=30 s after boot, one at a time; a gap is drawn per navigation', async () => {
    const l = lane(0, 0.5, 0, 0);
    const s = navigate(l, 3, 5 * S);
    await vi.advanceTimersByTimeAsync(10 * 60 * S);
    await s.done;
    expect(s.settled.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    expect(s.starts[0] - T0).toBe(30 * S); // boot gap fraction 0
    expect(s.starts[1] - s.starts[0]).toBe(60 * S); // second gap fraction 0.5 -> 60 s, drawn at the first navigation
    expect(s.starts[2] - s.starts[1]).toBe(30 * S);
    expect(s.max).toBe(1);
  });

  it('a slow page never shortens the next gap: the gap counts from the previous navigation START', async () => {
    const l = lane(0, 0);
    const s = navigate(l, 2, 45 * S);
    await vi.advanceTimersByTimeAsync(5 * 60 * S);
    await s.done;
    // waited for the page (mutex), not 45 s + 30 s; +1 ms is the fake timer's minimum tick for a 0 ms wait
    expect(s.starts[1] - s.starts[0]).toBeGreaterThanOrEqual(45 * S);
    expect(s.starts[1] - s.starts[0]).toBeLessThan(46 * S);
    expect(s.max).toBe(1);
  });

  it('slow setup before the goto (Chrome launch): the next gap counts from the goto, so gotos stay >=30 s apart', async () => {
    const l = lane(0, 0, 0);
    const s = navigate(l, 2, S, undefined, 10 * S);
    await vi.advanceTimersByTimeAsync(5 * 60 * S);
    await s.done;
    expect(s.starts[0] - T0).toBe(40 * S); // 30 s boot gap + 10 s launch
    expect(s.starts[1] - s.starts[0]).toBe(40 * S); // 30 s gap from the first goto + its own 10 s setup
  });

  it('a pause landing during setup (before markStart) -> no goto, linkedin_login', async () => {
    const l = lane(0, 0);
    const s = navigate(l, 1, S, undefined, 10 * S);
    await vi.advanceTimersByTimeAsync(35 * S); // in setup
    l.paused = true;
    await vi.advanceTimersByTimeAsync(10 * S);
    await s.done;
    expect(s.starts).toEqual([]);
    expect((s.settled[0] as PromiseRejectedResult).reason).toMatchObject({ kind: 'linkedin_login' });
  });

  it('an abort landing during setup -> markStart rejects with the abort reason, no goto', async () => {
    const l = lane(0);
    const ctl = new AbortController();
    const s = navigate(l, 1, S, ctl.signal, 10 * S);
    await vi.advanceTimersByTimeAsync(35 * S);
    const reason = new Error('superseded');
    ctl.abort(reason);
    await vi.advanceTimersByTimeAsync(10 * S);
    await s.done;
    expect(s.starts).toEqual([]);
    expect(s.settled[0]).toEqual({ status: 'rejected', reason });
  });

  it('fn that never calls markStart: the gap counts from its END (it may have navigated)', async () => {
    const l = lane(0, 0);
    const first = l.withNavigation(() => new Promise((r) => setTimeout(r, 20 * S)), new AbortController().signal);
    const s = navigate(l, 1, S);
    await vi.advanceTimersByTimeAsync(5 * 60 * S);
    await first;
    await s.done;
    expect(s.starts).toEqual([T0 + 30 * S + 20 * S + 30 * S]);
  });

  it('paused -> 0 navigations; the call fails linkedin_login; canStart false even after the gap', async () => {
    const l = lane(0);
    l.paused = true;
    const s = navigate(l, 2, S);
    await vi.advanceTimersByTimeAsync(5 * 60 * S);
    await s.done;
    expect(s.starts).toEqual([]);
    for (const r of s.settled) {
      expect(r.status).toBe('rejected');
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(ReaderError);
      expect((r as PromiseRejectedResult).reason.kind).toBe('linkedin_login');
    }
    expect(l.canStart(T0 + 10 * 60 * S)).toBe(false);
  });

  it('pause landing during the gap wait -> that navigation does not happen', async () => {
    const l = lane(0);
    const s = navigate(l, 1, S);
    await vi.advanceTimersByTimeAsync(10 * S);
    l.paused = true;
    await vi.advanceTimersByTimeAsync(60 * S);
    await s.done;
    expect(s.starts).toEqual([]);
  });

  it('abort during the gap wait rejects with the abort reason at once, no navigation', async () => {
    const l = lane(0);
    const ctl = new AbortController();
    const s = navigate(l, 1, S, ctl.signal);
    await vi.advanceTimersByTimeAsync(10 * S);
    const reason = new Error('superseded');
    ctl.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    await s.done;
    expect(s.settled[0]).toEqual({ status: 'rejected', reason });
    expect(s.starts).toEqual([]);
  });

  it('abort before the call (gap already elapsed) -> no navigation', async () => {
    const l = lane(0);
    await vi.advanceTimersByTimeAsync(60 * S);
    const ctl = new AbortController();
    ctl.abort(new Error('gone'));
    const s = navigate(l, 1, S, ctl.signal);
    await vi.advanceTimersByTimeAsync(S);
    await s.done;
    expect(s.starts).toEqual([]);
    expect(s.settled[0].status).toBe('rejected');
  });

  it('an aborted waiter does not move lastNavAt: the next caller still waits only the original gap', async () => {
    const l = lane(0, 0);
    const ctl = new AbortController();
    const a = navigate(l, 1, S, ctl.signal);
    ctl.abort(new Error('x'));
    const b = navigate(l, 1, S);
    await vi.advanceTimersByTimeAsync(2 * 60 * S);
    await Promise.all([a.done, b.done]);
    expect(b.starts).toEqual([T0 + 30 * S]);
  });

  it('a waiter aborted mid-gap (or refused by a pause) never entered fn: it does not restart the gap', async () => {
    const l = lane(0, 0, 0);
    const ctl = new AbortController();
    const a = navigate(l, 1, S, ctl.signal);
    await vi.advanceTimersByTimeAsync(20 * S);
    ctl.abort(new Error('x'));
    const b = navigate(l, 1, S);
    await vi.advanceTimersByTimeAsync(2 * 60 * S);
    await Promise.all([a.done, b.done]);
    expect(b.starts).toEqual([T0 + 30 * S]);
    // a call refused by a pause mid-gap does not restart it either
    const l2 = lane(0, 0, 0);
    l2.paused = true;
    const c = navigate(l2, 1, S);
    await vi.advanceTimersByTimeAsync(40 * S);
    await c.done;
    l2.paused = false;
    expect(l2.canStart(Date.now())).toBe(true);
  });

  it('a failing navigation releases the mutex and the hold', async () => {
    const l = lane(0, 0);
    const bad = l.withNavigation(() => Promise.reject(new Error('boom')), new AbortController().signal);
    const good = navigate(l, 1, S);
    const r = Promise.allSettled([bad]);
    await vi.advanceTimersByTimeAsync(2 * 60 * S);
    expect((await r)[0].status).toBe('rejected');
    await good.done;
    expect(good.starts).toEqual([T0 + 60 * S]);
    expect(l.busy).toBe(false);
  });

  it('busy reflects every holder: hold(), a navigation (gap wait included); canStart false while busy', async () => {
    const l = lane(0, 0);
    await vi.advanceTimersByTimeAsync(60 * S);
    expect(l.busy).toBe(false);
    expect(l.canStart(Date.now())).toBe(true);
    const release = l.hold();
    expect(l.busy).toBe(true);
    expect(l.canStart(Date.now())).toBe(false);
    release();
    release(); // idempotent: a double release must not free someone else's hold
    expect(l.busy).toBe(false);
    const other = l.hold();
    expect(l.busy).toBe(true);
    other();
    const s = navigate(l, 2, S);
    expect(l.busy).toBe(true); // second caller is still waiting its gap
    await vi.advanceTimersByTimeAsync(2 * S);
    expect(s.starts).toHaveLength(1);
    expect(l.busy).toBe(true);
    await vi.advanceTimersByTimeAsync(60 * S);
    await s.done;
    expect(l.busy).toBe(false);
  });
  it('bypassPause: a paused lane still navigates (the import clears the pause) but takes the mutex and the gap', async () => {
    const l = lane(0, 0);
    l.paused = true;
    const sig = new AbortController().signal;
    const starts: number[] = [];
    const nav = (opts?: { bypassPause: boolean }) =>
      l.withNavigation(async (markStart) => (markStart(), starts.push(Date.now()), 'ok'), sig, opts);
    const refused = nav().catch((e: unknown) => e);
    const a = nav({ bypassPause: true });
    const b = nav({ bypassPause: true });
    await vi.advanceTimersByTimeAsync(5 * 60 * S);
    expect(await refused).toMatchObject({ kind: 'linkedin_login' });
    expect(await Promise.all([a, b])).toEqual(['ok', 'ok']);
    // +1 ms: the fake timer's minimum tick for a 0 ms wait
    expect(starts[0] - T0).toBeGreaterThanOrEqual(30 * S); // boot gap honoured
    expect(starts[0] - T0).toBeLessThan(31 * S);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(30 * S); // gap honoured between bypass navigations
    expect(starts[1] - starts[0]).toBeLessThan(31 * S);
    expect(l.paused).toBe(true); // the lane never unpauses itself
  });
  it('bypassPause: a pause landing mid-setup does not stop a bypass navigation', async () => {
    const l = lane(0);
    const s = { n: 0 };
    const p = l.withNavigation(async (markStart) => {
      await new Promise((r) => setTimeout(r, 5 * S));
      markStart();
      s.n++;
    }, new AbortController().signal, { bypassPause: true });
    await vi.advanceTimersByTimeAsync(31 * S);
    l.paused = true;
    await vi.advanceTimersByTimeAsync(10 * S);
    await p;
    expect(s.n).toBe(1);
  });
});
