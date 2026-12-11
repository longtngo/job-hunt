// UploadTracker on a fake page and a fake clock: what each answer, silence and abort does to a field's upload.
import { EventEmitter } from 'node:events';
import type { Page, Request, Response } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPLOAD_MS, UploadTracker } from './uploads';

const MS = { window: 10_000, quiet: 3000, pending: 60_000 };
type Req = { method?: string; type?: string; ct?: string };
const req = (o: Req = {}, error?: string): Request =>
  ({
    method: () => o.method ?? 'POST',
    resourceType: () => o.type ?? 'xhr',
    headers: () => ({ 'content-type': o.ct ?? 'multipart/form-data; boundary=x' }),
    failure: () => (error ? { errorText: error } : null),
  }) as unknown as Request;
const res = (r: Request, status: number) => ({ request: () => r, status: () => status }) as unknown as Response;

let page: EventEmitter;
let t: UploadTracker;
let ac: AbortController;
beforeEach(() => {
  vi.useFakeTimers();
  page = new EventEmitter();
  t = new UploadTracker(page as unknown as Page, Date.now, MS);
  ac = new AbortController();
});
afterEach(() => vi.useRealTimers());

/** The upload the page raises in the open window, then `ms` later its answer (a status, or a failure text). */
const upload = async (answer: number | string, after = 0, o: Req = {}) => {
  const r = req(o, typeof answer === 'string' ? answer : undefined);
  page.emit('request', r);
  await vi.advanceTimersByTimeAsync(after);
  page.emit(typeof answer === 'string' ? 'requestfailed' : 'response', typeof answer === 'string' ? r : res(r, answer));
  return r;
};
const settled = (key = 'a') => {
  const out: unknown[] = [];
  const p = t.settle(key, ac.signal).then((x) => out.push(x), (e: unknown) => out.push(['rejected', e]));
  return { out, p };
};

describe('settle', () => {
  it('2xx: taken', async () => {
    t.open('a');
    const s = settled();
    await upload(200);
    await s.p;
    expect(s.out).toEqual(['taken']);
    expect(t.refusedOf('a')).toBeUndefined();
  });
  it('a failed request: refused with its error text, and refusedOf says so', async () => {
    t.open('a');
    const s = settled();
    await upload('net::ERR_BLOCKED_BY_CLIENT');
    await s.p;
    expect(s.out).toEqual([{ refused: 'net::ERR_BLOCKED_BY_CLIENT' }]);
    expect(t.refusedOf('a')).toBe('net::ERR_BLOCKED_BY_CLIENT');
  });
  it.each([[200, 'taken'], [201, 'taken'], [204, 'taken'], [199, { refused: 'status 199' }], [301, { refused: 'status 301' }], [400, { refused: 'status 400' }], [500, { refused: 'status 500' }]])('a %i answer: %j', async (status, want) => {
    t.open('a');
    const s = settled();
    await upload(status);
    await s.p;
    expect(s.out).toEqual([want]);
  });
  it('a 403: refused with status 403', async () => {
    t.open('a');
    const s = settled();
    await upload(403);
    await s.p;
    expect(s.out).toEqual([{ refused: 'status 403' }]);
  });
  it('no upload for 3 s: taken; a 403 at 4 s still sets refusedOf', async () => {
    t.open('a');
    const s = settled();
    await vi.advanceTimersByTimeAsync(2999);
    expect(s.out).toEqual([]);
    expect(t.inFlight('a')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.out).toEqual(['taken']);
    expect(t.inFlight('a')).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    await upload(403);
    expect(t.refusedOf('a')).toBe('status 403');
  });
  it('an upload raised at 2.9 s and answered at 5 s is waited for, not taken at 3 s', async () => {
    t.open('a');
    const s = settled();
    await vi.advanceTimersByTimeAsync(2900);
    const r = req();
    page.emit('request', r);
    await vi.advanceTimersByTimeAsync(2100);
    expect(s.out).toEqual([]);
    expect(t.inFlight('a')).toBe(true);
    page.emit('response', res(r, 403));
    await s.p;
    expect(s.out).toEqual([{ refused: 'status 403' }]);
  });
  it('unanswered at 60 s: refused, did not finish (and it stays refused if the page answers 200 later)', async () => {
    t.open('a');
    const s = settled();
    const r = req();
    page.emit('request', r);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(s.out).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.out).toEqual([{ refused: 'did not finish' }]);
    expect(t.refusedOf('a')).toBe('did not finish');
    page.emit('response', res(r, 200));
    expect(t.refusedOf('a')).toBe('did not finish');
  });
  it('an abort rejects with its reason and leaves the state alone: the window still counts what the page raises', async () => {
    t.open('a');
    const s = settled();
    ac.abort(new Error('took control'));
    await s.p;
    expect(s.out).toEqual([['rejected', ac.signal.reason]]);
    expect(t.refusedOf('a')).toBeUndefined();
    expect(t.inFlight('a')).toBe(true);
    await upload(403, 1300);
    expect(t.refusedOf('a')).toBe('status 403');
  });
  it('an already aborted signal rejects at once', async () => {
    t.open('a');
    ac.abort(new Error('closed'));
    const s = settled();
    await s.p;
    expect(s.out).toEqual([['rejected', ac.signal.reason]]);
  });
  it('a timer that fires before the clock reads the bound waits the rest, not forever', async () => {
    t = new UploadTracker(page as unknown as Page, () => Math.floor(Date.now() * 0.999), MS); // a clock that runs a little slow against the timers
    t.open('a');
    const s = settled();
    await vi.advanceTimersByTimeAsync(MS.quiet);
    expect(s.out).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(s.out).toEqual(['taken']);
  });
  it('a timer that fires a millisecond early, with the clock ticking to the bound during the check, is taken at the quiet time, not held to 60 s', async () => {
    // The clock reads 1 ms behind the timers once, at the quiet bound: the check sees age 2999 (undecided), then the bound (no wait left).
    let at = -1;
    let lagged = false;
    t = new UploadTracker(page as unknown as Page, () => {
      const now = Date.now();
      if (at >= 0 && now === at + MS.quiet && !lagged) {
        lagged = true;
        return now - 1;
      }
      return now;
    }, MS);
    at = Date.now();
    t.open('a');
    const s = settled();
    await vi.advanceTimersByTimeAsync(MS.quiet + 20);
    expect(lagged).toBe(true);
    expect(s.out).toEqual(['taken']);
  });
  it('the same early timer at the pending bound, with an upload still unanswered: refused at 60 s, not left to hang', async () => {
    // The clock reads 1 ms behind once, at the pending bound: the check sees age 59 999 (undecided) and must set one more timer for the 1 ms left.
    let at = -1;
    let lagged = false;
    t = new UploadTracker(page as unknown as Page, () => {
      const now = Date.now();
      if (at >= 0 && now === at + MS.pending && !lagged) {
        lagged = true;
        return now - 1;
      }
      return now;
    }, MS);
    at = Date.now();
    t.open('a');
    const s = settled();
    page.emit('request', req()); // raised, never answered
    await vi.advanceTimersByTimeAsync(MS.pending + 20);
    expect(lagged).toBe(true);
    expect(s.out).toEqual([{ refused: 'did not finish' }]);
  });
  it('a settled or aborted wait leaves no timer behind', async () => {
    t.open('a');
    const s = settled();
    await upload(200);
    await s.p;
    expect(vi.getTimerCount()).toBe(0);
    t.open('a');
    const b = settled();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    ac.abort(new Error('closed'));
    await b.p;
    expect(vi.getTimerCount()).toBe(0);
  });
  it('a key never opened is taken (nothing was set)', async () => {
    const s = settled('never');
    await s.p;
    expect(s.out).toEqual(['taken']);
  });
});

describe('rekey', () => {
  it('a remount while a second attach is in flight: its 2xx clears the earlier refusal on the NEW stamp, however settle was keyed', async () => {
    for (const settleKey of ['a', 'b']) {
      t = new UploadTracker(page as unknown as Page, Date.now, MS);
      t.open('a');
      await upload(403);
      t.open('a'); // the user attaches again
      const r = req();
      page.emit('request', r);
      const early = settleKey === 'a' ? settled('a') : undefined; // waiting on the old stamp across the remount
      t.rekey('a', 'b'); // the page re-renders the input meanwhile
      const s = early ?? settled('b'); // or asked after it, by the new stamp
      page.emit('response', res(r, 200));
      await s.p;
      expect([settleKey, s.out, t.refusedOf('a'), t.refusedOf('b')]).toEqual([settleKey, ['taken'], undefined, undefined]);
    }
  });

  it('a refusal and a window follow the field to its new stamp; a late answer lands there', async () => {
    t.open('a');
    await upload(403);
    t.rekey('a', 'b');
    expect([t.refusedOf('a'), t.refusedOf('b')]).toEqual([undefined, 'status 403']);
    t.open('c');
    const r = req();
    page.emit('request', r);
    t.rekey('c', 'd');
    page.emit('response', res(r, 403)); // answered after the remount
    expect([t.refusedOf('c'), t.refusedOf('d')]).toEqual([undefined, 'status 403']);
  });

  // A stale stamp (kept while the page showed two inputs of the field) re-keyed onto the input the user then attached into.
  it('onto a stamp with a window of its own: nothing moves, and that window\'s late refusal still lands there', async () => {
    t.open('a');
    await upload(200); // the older input's file, taken
    t.open('b');
    const r = req();
    page.emit('request', r); // the newer input's file, in flight
    const moved = t.rekey('a', 'b');
    page.emit('response', res(r, 403));
    expect([moved, t.refusedOf('b')]).toEqual([false, 'status 403']);
  });

  it('onto a stamp with a window of its own: its own answer stands, the older refusal does not move over it', async () => {
    t.open('a');
    await upload(403);
    t.open('b');
    await upload(200);
    expect([t.rekey('a', 'b'), t.refusedOf('b')]).toEqual([false, undefined]);
  });

  it('onto a fresh stamp: moved (true)', async () => {
    t.open('a');
    await upload(403);
    expect([t.rekey('a', 'b'), t.refusedOf('b')]).toEqual([true, 'status 403']);
  });
});

describe('what is an upload, and whose', () => {
  it('only a non-GET xhr/fetch with a multipart content type counts: others leave the window quiet', async () => {
    t.open('a');
    page.emit('request', req({ method: 'GET' }));
    page.emit('request', req({ type: 'document' }));
    page.emit('request', req({ type: 'script' }));
    page.emit('request', req({ ct: 'application/json' }));
    page.emit('request', req({ ct: 'text/multipart/form-data' }));
    await vi.advanceTimersByTimeAsync(MS.quiet);
    expect(t.inFlight('a')).toBe(false);
    const s = settled();
    await s.p;
    expect(s.out).toEqual(['taken']);
  });
  it.each([['xhr', 'multipart/form-data; boundary=x'], ['fetch', 'Multipart/Form-Data'], ['xhr', 'multipart/form-data']])('a %s with %s is an upload: still pending after the quiet time', async (type, ct) => {
    t.open('a');
    page.emit('request', req({ type, ct, method: 'PUT' }));
    await vi.advanceTimersByTimeAsync(MS.quiet);
    expect(t.inFlight('a')).toBe(true);
  });
  it('a request after the 10 s window, or before any open, is no field upload', async () => {
    page.emit('request', req());
    t.open('a');
    await vi.advanceTimersByTimeAsync(MS.window);
    const late = req();
    page.emit('request', late);
    page.emit('requestfailed', late);
    expect(t.refusedOf('a')).toBeUndefined();
    expect(t.inFlight('a')).toBe(false);
  });
  it('the next open takes the window over: an upload raised after it is the new key\'s, not the old one\'s', async () => {
    t.open('a');
    t.open('b');
    await upload(403);
    expect(t.refusedOf('b')).toBe('status 403');
    expect(t.refusedOf('a')).toBeUndefined();
  });
  it('a response for a request the tracker never counted changes nothing', () => {
    t.open('a');
    page.emit('response', res(req(), 500));
    page.emit('requestfailed', req({}, 'x'));
    expect(t.refusedOf('a')).toBeUndefined();
  });
});

describe('a later set on the same key', () => {
  it('a second open whose settle is taken clears the refusal', async () => {
    t.open('a');
    await upload(403);
    expect(t.refusedOf('a')).toBe('status 403');
    t.open('a');
    expect(t.refusedOf('a')).toBe('status 403'); // not cleared by the set itself, only by its upload taken
    const s = settled();
    await upload(200);
    await s.p;
    expect(s.out).toEqual(['taken']);
    expect(t.refusedOf('a')).toBeUndefined();
  });
  it('a second open whose settle is refused keeps it refused, with the new reason', async () => {
    t.open('a');
    await upload(403);
    t.open('a');
    const s = settled();
    await upload(500);
    await s.p;
    expect(t.refusedOf('a')).toBe('status 500');
  });
  it('an older window that settles taken does not clear a newer window\'s refusal', async () => {
    t.open('a');
    const r1 = req();
    page.emit('request', r1); // the older window's upload, unanswered
    const old = settled(); // waits on the older window
    t.open('a');
    await upload(403); // the newer window's upload is refused
    expect(t.refusedOf('a')).toBe('status 403');
    page.emit('response', res(r1, 200)); // the older upload answers 2xx: its settle is taken
    await old.p;
    expect(old.out).toEqual(['taken']);
    expect(t.refusedOf('a')).toBe('status 403');
  });
  it('an older set\'s late failure does not refuse the file set since; one key\'s refusal leaves another\'s alone', async () => {
    t.open('a');
    const old = req();
    page.emit('request', old);
    t.open('a');
    const s = settled();
    await upload(200);
    await s.p;
    page.emit('requestfailed', old);
    expect(t.refusedOf('a')).toBeUndefined();
    t.open('b');
    await upload(403);
    expect(t.refusedOf('b')).toBe('status 403');
    expect(t.refusedOf('a')).toBeUndefined();
  });
});

describe('the shipped timings', () => {
  it('quiet 3 s, pending 60 s, window 10 s (the design sizes them; every other spec injects its own)', () => {
    expect(UPLOAD_MS).toEqual({ quiet: 3000, pending: 60_000, window: 10_000 });
  });
});

describe('windowEnd', () => {
  const done = () => {
    const out: unknown[] = [];
    const p = t.windowEnd(ac.signal).then(() => out.push('ended'), (e: unknown) => out.push(['rejected', e]));
    return { out, p };
  };
  it('no window open: at once', async () => {
    const d = done();
    await d.p;
    expect(d.out).toEqual(['ended']);
  });
  it('an open window: ends 10 s after its set, not before', async () => {
    t.open('a');
    await vi.advanceTimersByTimeAsync(4000);
    const d = done();
    await vi.advanceTimersByTimeAsync(5999);
    expect(d.out).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(d.out).toEqual(['ended']);
  });
  it('a window that already failed: at once', async () => {
    t.open('a');
    await upload(403);
    const d = done();
    await d.p;
    expect(d.out).toEqual(['ended']);
  });
  it('an already aborted signal rejects at once', async () => {
    t.open('a');
    ac.abort(new Error('closed'));
    const d = done();
    await d.p;
    expect(d.out[0]).toEqual(['rejected', expect.anything()]);
  });
  it('an abort rejects', async () => {
    t.open('a');
    const d = done();
    ac.abort(new Error('took control'));
    await d.p;
    expect(d.out[0]).toEqual(['rejected', expect.anything()]);
  });
});

it('dispose: the page listeners are gone', async () => {
  t.open('a');
  t.dispose();
  expect(page.listenerCount('request') + page.listenerCount('requestfailed') + page.listenerCount('response')).toBe(0);
});
