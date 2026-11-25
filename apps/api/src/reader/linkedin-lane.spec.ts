import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LinkedinLane } from './linkedin-lane';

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

  it('a waiter aborted mid-gap never entered fn: it does not restart the gap', async () => {
    const l = lane(0, 0, 0);
    const ctl = new AbortController();
    const a = navigate(l, 1, S, ctl.signal);
    await vi.advanceTimersByTimeAsync(20 * S);
    ctl.abort(new Error('x'));
    const b = navigate(l, 1, S);
    await vi.advanceTimersByTimeAsync(2 * 60 * S);
    await Promise.all([a.done, b.done]);
    expect(b.starts).toEqual([T0 + 30 * S]);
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

  describe('acquire', () => {
    const sig = () => new AbortController().signal;
    /** Resolves to the release once granted; `got.release` is set at that moment. */
    const take = (l: LinkedinLane, label: string, signal = sig()) => {
      const got: { release?: (o?: { stamp?: boolean }) => void } = {};
      const p = l.acquire(label, signal).then((r) => (got.release = r));
      return Object.assign(got, { p });
    };

    it("view waits behind a run; run's page 2 still navigates; release grants the view before any code after it", async () => {
      const l = lane(0, 0, 0);
      const log: string[] = [];
      const page = (name: string) =>
        l.withNavigation(async (mark) => {
          mark();
          log.push(`${name}@${(Date.now() - T0) / S}`);
        }, sig());
      const release = l.hold('run 1');
      const p1 = page('p1');
      const view = take(l, 'view');
      await vi.advanceTimersByTimeAsync(30 * S);
      await p1;
      const p2 = page('p2'); // the run's own second page is not blocked by the waiting view
      await vi.advanceTimersByTimeAsync(60 * S);
      await p2;
      expect(log).toEqual(['p1@30', 'p2@60']);
      expect(view.release).toBeUndefined();
      expect(l.holderLabels()).toEqual(['run 1']);
      release();
      // no await: the grant happened inside release, so a queued run's claim right after it already sees the lane busy
      expect(l.holderLabels()).toEqual(['view']);
      expect(l.canStart(Date.now() + 10 * 60 * S)).toBe(false);
      await view.p;
      view.release!();
      expect(l.busy).toBe(false);
    });

    it('queued run cannot claim while an acquirer waits or holds; true again 30-90 s after release({stamp:true})', async () => {
      const l = lane(0, 0.999);
      await vi.advanceTimersByTimeAsync(60 * S);
      const run = l.hold('run 1');
      const view = take(l, 'view');
      expect(l.canStart(Date.now())).toBe(false); // run holds, view waits
      run();
      await view.p;
      expect(l.canStart(Date.now())).toBe(false); // view holds
      view.release!({ stamp: true });
      expect(l.canStart(Date.now() + 30 * S - 1)).toBe(false);
      expect(l.canStart(Date.now() + 89 * S)).toBe(false); // second draw 0.999 -> just under 90 s
      expect(l.canStart(Date.now() + 90 * S)).toBe(true);
    });

    it('release without stamp leaves the gap alone', async () => {
      const l = lane(0, 0);
      await vi.advanceTimersByTimeAsync(60 * S);
      (await l.acquire('view', sig()))();
      expect(l.canStart(Date.now())).toBe(true);
    });

    it('check + profile read + view acquiring together run one at a time, in order, and all finish', async () => {
      const l = lane(0, 0, 0, 0, 0, 0);
      const order: string[] = [];
      let inFlight = 0;
      let max = 0;
      const task = async (label: string, pages: number) => {
        const release = await l.acquire(label, sig());
        try {
          for (let i = 0; i < pages; i++) {
            await l.withNavigation(async (mark) => {
              mark();
              max = Math.max(max, ++inFlight);
              order.push(`${label}${i}`);
              await new Promise((r) => setTimeout(r, S));
              inFlight--;
            }, sig());
          }
        } finally {
          release();
        }
      };
      const all = Promise.all([task('check', 1), task('profile', 2), task('view', 1)]);
      await vi.advanceTimersByTimeAsync(10 * 60 * S);
      await all;
      expect(order).toEqual(['check0', 'profile0', 'profile1', 'view0']);
      expect(max).toBe(1);
      expect(l.busy).toBe(false);
      expect(l.holderLabels()).toEqual([]);
    });

    it('abort while waiting leaves no hold and grants the next waiter; the other waiter is untouched', async () => {
      const l = lane();
      const ctl = new AbortController();
      const release = l.hold();
      expect(l.holderLabels()).toEqual(['run']);
      const a = take(l, 'a', ctl.signal);
      const rejected = expect(a.p).rejects.toThrow('gone');
      const b = take(l, 'b');
      const c = take(l, 'c');
      ctl.abort(new Error('gone'));
      await rejected;
      expect(l.holderLabels()).toEqual(['run']);
      release();
      expect(l.holderLabels()).toEqual(['b']);
      await b.p;
      expect(c.release).toBeUndefined();
      b.release!();
      expect(l.holderLabels()).toEqual(['c']);
      await c.p;
      c.release!();
      expect(l.busy).toBe(false);
    });

    it('abort after the grant does not drop a later waiter from the queue', async () => {
      const l = lane();
      const ctl = new AbortController();
      const release = l.hold();
      const a = take(l, 'a', ctl.signal);
      const b = take(l, 'b');
      release();
      await a.p;
      ctl.abort(new Error('late')); // DELETE right after the grant: a still holds, b must still be next
      a.release!();
      expect(l.holderLabels()).toEqual(['b']);
      await b.p;
    });

    it('an already-aborted signal rejects at once, even on an idle lane, and holds nothing', async () => {
      const l = lane();
      const ctl = new AbortController();
      ctl.abort(new Error('gone'));
      await expect(l.acquire('view', ctl.signal)).rejects.toThrow('gone');
      expect(l.busy).toBe(false);
    });

    it('release twice is a no-op: it does not grant the second waiter while the first holds', async () => {
      const l = lane();
      const release = l.hold();
      const a = take(l, 'a');
      const b = take(l, 'b');
      release();
      release();
      await a.p;
      expect(l.holderLabels()).toEqual(['a']);
      expect(b.release).toBeUndefined();
      a.release!();
      a.release!();
      expect(l.holderLabels()).toEqual(['b']);
      await b.p;
    });
  });
});
