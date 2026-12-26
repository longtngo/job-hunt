import { Logger } from '@nestjs/common';
import type { AdapterEntry, AdapterOutcome, AdapterResults } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchAdapterState, searchRuns, searches } from '../../db/schema';
import { makeFixture, type Fixture } from '../../jobs/test-helpers';
import { SqliteAdapterStateStore } from './adapter-state';
import { ADAPTER_ORDER } from './registry';
import { ADAPTER_BUDGET_MS, HTTP_CAP_MS, LANE_CAP_MS, laneRead, runAdapterPhase } from './runner';
import type { AdapterCtx, AdapterHit, AdapterResult, AdapterRunCtx, AdapterStateStore, LaneReader, SearchAdapter } from './types';

// A 48h window: NOW - WINDOW_START = 48h, the first-run window, so a 1h-only board overflows and a 48h board does not.
const WINDOW_START = new Date('2026-12-05T00:00:00.000Z');
const NOW = new Date('2026-12-07T00:00:00.000Z');
const T0 = 1_000;

function ctx(over: Partial<AdapterCtx> = {}): AdapterCtx {
  return { queries: ['engineer'], titles: 'engineer', locations: ['US'], windowStart: WINDOW_START, now: NOW, ...over };
}

function result(over: Partial<AdapterResult> = {}): AdapterResult {
  return { hits: [], observed: 0, raw: 0, validated: false, staleNewest: null, error: null, ...over };
}

function hit(url = 'https://boards.example.com/j/1'): AdapterHit {
  return { url, title: 'Engineer', company: 'Example', location: 'US', workMode: 'remote', salary: null, snippet: 's', postedAt: null };
}

interface RecordCall { searchId: number; domain: string; outcome: AdapterOutcome; error: string | null }

/** In-memory store: records the call shape (matrix arms assert on it); only `get` needs real data (the simplify probe verdict). */
function fakeState(seed: Record<string, { probeOk?: boolean | null }> = {}): AdapterStateStore & { calls: RecordCall[] } {
  const probes = new Map<string, boolean | null>();
  for (const [domain, v] of Object.entries(seed)) probes.set(domain, v.probeOk ?? null);
  const calls: RecordCall[] = [];
  return {
    calls,
    get: (_searchId, domain) => (probes.has(domain) ? { consecutiveFailures: 0, lastError: null, probeOk: probes.get(domain) ?? null, probedAt: null } : undefined),
    setProbe: () => undefined,
    record: (searchId, domain, outcome, error) => { calls.push({ searchId, domain, outcome, error }); },
    warnings: () => [],
  };
}

function phase(args: {
  adapters: SearchAdapter[]; sites?: string[]; state?: AdapterStateStore; now?: () => number; deadlineAt?: number;
  lane?: LaneReader | null; onEntry?: (e: AdapterEntry) => void; windowStart?: Date; ctx?: AdapterCtx;
}): Promise<AdapterEntry[]> {
  return runAdapterPhase({
    searchId: 1,
    windowStart: args.windowStart ?? WINDOW_START,
    sites: args.sites ?? args.adapters.map((a) => a.domain),
    ctx: args.ctx ?? ctx(),
    adapters: args.adapters,
    state: args.state ?? fakeState(),
    // deps.fetch rides along for the adapters' construction (Task 6 passes one deps object to both); the runner itself never fetches.
    deps: { fetch: globalThis.fetch, lane: args.lane ?? null, now: args.now ?? (() => T0), deadlineAt: args.deadlineAt ?? T0 + ADAPTER_BUDGET_MS },
    onEntry: args.onEntry ?? (() => undefined),
  }).then((r) => r.entries);
}

describe('adapter phase runner', () => {
  it('pins the budget and cap constants', () => {
    expect(ADAPTER_BUDGET_MS).toBe(600_000);
    expect(HTTP_CAP_MS).toBe(30_000);
    expect(LANE_CAP_MS).toBe(240_000);
  });

  describe('laneRead (the shared lane cap)', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('forwards the read options to the lane (the withLinks wiring) and returns the result untouched', async () => {
      const seen: { url: string; opts?: { withLinks?: boolean } }[] = [];
      const links = [{ href: 'https://x/j/1', text: 'J 1' }];
      const lane: LaneReader = { read: async (url, _signal, opts) => { seen.push({ url, opts }); return { text: 't', links }; } };
      const r = await laneRead(lane, 'https://x/search', { withLinks: true });
      expect(r).toEqual({ text: 't', links });
      expect(seen).toEqual([{ url: 'https://x/search', opts: { withLinks: true } }]);
    });

    it('forwards withCards and returns the cards untouched', async () => {
      const seen: unknown[] = [];
      const cards = [{ id: '1', title: 'T', company: null, location: null, posted: null, salary: null }];
      const lane: LaneReader = { read: async (_url, _signal, opts) => { seen.push(opts); return { text: 't', cards }; } };
      expect(await laneRead(lane, 'https://x/search', { withCards: true })).toEqual({ text: 't', cards });
      expect(seen).toEqual([{ withCards: true }]);
    });

    it('flag-off keeps the call shape identical: the lane receives no options object', async () => {
      const seen: unknown[] = [];
      const lane: LaneReader = { read: async (_url, _signal, opts) => { seen.push(opts); return { text: 't' }; } };
      const r = await laneRead(lane, 'https://x/search');
      expect(r).toEqual({ text: 't' });
      expect(seen).toEqual([undefined]);
    });

    it('a lane that never resolves and ignores the abort is capped at LANE_CAP_MS: the signal fires and the read rejects with the cap text', async () => {
      let captured: AbortSignal | undefined;
      const lane: LaneReader = { read: (_url, signal) => { captured = signal; return new Promise(() => undefined); } };
      const p = laneRead(lane, 'https://x/search');
      // The rejection expectation is attached BEFORE the timers advance: p rejects during the advance, and a
      // rejection nobody has attached to yet is an unhandled rejection (vitest fails the file over it).
      const rejected = expect(p).rejects.toThrow('lane read timeout');
      await vi.advanceTimersByTimeAsync(LANE_CAP_MS);
      await rejected;
      expect(captured!.aborted).toBe(true); // the cap aborts too: a lane honouring the signal lets go at once
    });

    it('a lane whose read throws SYNCHRONOUSLY: the throw propagates and the cap timer is cleared (no orphaned rejector)', async () => {
      // A sync throw escapes lane.read() before the race: the cap timer must still be cleared by the finally,
      // or it stays armed and its rejector fires at LANE_CAP_MS with no handler (unhandledRejection + a leak).
      const lane: LaneReader = { read: () => { throw new Error('sync boom'); } };
      await expect(laneRead(lane, 'https://x/search')).rejects.toThrow('sync boom');
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('outcome matrix', () => {
    it('row 1: budget already expired before the adapter starts -> budget-exhausted, adapter never invoked', async () => {
      let ran = false;
      const st = fakeState();
      const entries = await phase({
        adapters: [{ domain: 'remoteok.com', run: async () => { ran = true; return result({ hits: [hit()] }); } }],
        state: st, deadlineAt: T0, // now() = T0 >= deadlineAt
      });
      expect(ran).toBe(false);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ domain: 'remoteok.com', outcome: 'budget-exhausted', observed: 0, raw: 0, found: 0, durationMs: 0, error: 'adapter budget exhausted' });
      expect(st.calls).toHaveLength(1);
      expect(st.calls[0]).toEqual({ searchId: 1, domain: 'remoteok.com', outcome: 'budget-exhausted', error: 'adapter budget exhausted' });
    });

    it('row 2: window past the board filter max -> window-overflow, adapter NOT invoked', async () => {
      let ran = false;
      const st = fakeState();
      const entries = await phase({
        adapters: [{ domain: 'dice.com', filterOptions: [3_600_000], run: async () => { ran = true; return result({ hits: [hit()] }); } }], // 48h window vs 1h max filter
        state: st,
      });
      expect(ran).toBe(false);
      expect(entries[0]).toMatchObject({ domain: 'dice.com', outcome: 'window-overflow', error: 'window past board filter max' });
      expect(st.calls).toHaveLength(1);
      expect(st.calls[0]).toMatchObject({ outcome: 'window-overflow', error: 'window past board filter max' });
    });

    it('row 2 control: a board whose filter covers the window runs normally', async () => {
      const entries = await phase({
        adapters: [{ domain: 'dice.com', filterOptions: [3_600_000, 48 * 3_600_000], run: async () => result({ hits: [hit()] }) }],
      });
      expect(entries[0]).toMatchObject({ outcome: 'ok', found: 1 });
    });

    it('row 3: the adapter reports no session -> no-session', async () => {
      const st = fakeState();
      const entries = await phase({
        adapters: [{ domain: 'linkedin.com', lane: true, run: async () => ({ outcome: 'no-session' }) }],
        state: st, lane: {} as LaneReader,
      });
      expect(entries[0]).toMatchObject({ domain: 'linkedin.com', outcome: 'no-session', error: 'no session' });
      expect(st.calls).toHaveLength(1);
      expect(st.calls[0]).toMatchObject({ outcome: 'no-session', error: 'no session' });
    });

    it('row 4: a throwing adapter -> error with the status text only', async () => {
      const st = fakeState();
      const entries = await phase({
        adapters: [{ domain: 'remoteok.com', run: async () => { throw new Error('HTTP 429 too many requests'); } }],
        state: st,
      });
      expect(entries[0]).toMatchObject({ domain: 'remoteok.com', outcome: 'error', error: 'HTTP 429 too many requests', observed: 0, raw: 0, found: 0 });
      expect(st.calls).toHaveLength(1);
      expect(st.calls[0]).toMatchObject({ outcome: 'error', error: 'HTTP 429 too many requests' });
    });

    it('row 4: a non-Error throw is never echoed - the error text is generic', async () => {
      const entries = await phase({
        adapters: [{ domain: 'remoteok.com', run: async () => { throw '<html>user@example.com leaked body</html>'; } }],
      });
      expect(entries[0]!.outcome).toBe('error');
      expect(entries[0]!.error).toBe('adapter failed');
      expect(entries[0]!.error).not.toContain('example.com');
    });

    it('row 5: a feed adapter whose newest item predates the window -> stale', async () => {
      const st = fakeState();
      const newest = new Date(WINDOW_START.getTime() - 3_600_000);
      const entries = await phase({
        adapters: [{ domain: 'weworkremotely.com', feed: true, run: async () => result({ staleNewest: newest }) }],
        state: st,
      });
      expect(entries[0]).toMatchObject({
        domain: 'weworkremotely.com', outcome: 'stale',
        error: `stale feed: newest ${newest.toISOString()}, window ${WINDOW_START.toISOString()}`,
      });
      expect(st.calls).toHaveLength(1);
      expect(st.calls[0]).toMatchObject({ outcome: 'stale' });
    });

    it('the stale guard is feed-only: a query-search page with an old newest card is a real zero, not stale', async () => {
      const entries = await phase({
        adapters: [{ domain: 'dice.com', run: async () => result({ observed: 5, raw: 5, validated: true, staleNewest: new Date(WINDOW_START.getTime() - 86_400_000) }) }],
      });
      expect(entries[0]!.outcome).toBe('ok');
    });

    it('a feed adapter whose newest item is inside the window is not stale', async () => {
      const entries = await phase({
        adapters: [{ domain: 'remoteok.com', feed: true, run: async () => result({ hits: [hit()], staleNewest: new Date(WINDOW_START.getTime() + 1_000) }) }],
      });
      expect(entries[0]!.outcome).toBe('ok');
    });

    it('row 6: hits -> ok with found = hits.length', async () => {
      const st = fakeState();
      const entries = await phase({
        adapters: [{ domain: 'builtin.com', run: async () => result({ hits: [hit(), hit('https://boards.example.com/j/2')], observed: 2, raw: 4, validated: false }) }],
        state: st,
      });
      expect(entries[0]).toMatchObject({ domain: 'builtin.com', outcome: 'ok', observed: 2, raw: 4, found: 2, error: null });
      expect(st.calls[0]).toMatchObject({ outcome: 'ok', error: null });
    });

    it('row 6 carries the cut error: a fan-out cut with in-window hits stays ok, but the entry keeps the adapter error (diagnostic honesty)', async () => {
      // The query-page cut-with-in-window-hits shape: kept hits plus error 'adapter budget exhausted'. The
      // outcome is forced to ok by the matrix (hits > 0), so the error must ride on the entry or the
      // truncation is invisible (row 6 ok is not logged; skipAi and the increment rule key on outcome).
      const st = fakeState();
      const entries = await phase({
        adapters: [{ domain: 'dice.com', run: async () => result({ hits: [hit(), hit('https://boards.example.com/j/2')], observed: 3, raw: 3, validated: true, error: 'adapter budget exhausted' }) }],
        state: st,
      });
      expect(entries[0]).toMatchObject({ domain: 'dice.com', outcome: 'ok', observed: 3, raw: 3, found: 2, error: 'adapter budget exhausted' });
      expect(st.calls[0]).toMatchObject({ outcome: 'ok' }); // the record still sees ok: the counter-reset path is unchanged
    });

    it('row 7: a validated zero with observed > 0 is a genuine empty -> ok', async () => {
      const entries = await phase({
        adapters: [{ domain: 'remoteok.com', run: async () => result({ observed: 10, raw: 10, validated: true }) }],
      });
      expect(entries[0]).toMatchObject({ outcome: 'ok', observed: 10, found: 0, error: null });
    });

    it('row 7: a validated zero-card page (board-specific genuine-empty marker) -> ok', async () => {
      const entries = await phase({
        adapters: [{ domain: 'dice.com', run: async () => result({ observed: 0, raw: 0, validated: true, zeroCard: true }) }],
      });
      expect(entries[0]).toMatchObject({ outcome: 'ok', found: 0, error: null });
    });

    it('row 8: an unvalidated zero is error even with observed > 0', async () => {
      const entries = await phase({
        adapters: [{ domain: 'dice.com', run: async () => result({ observed: 10, raw: 10, validated: false }) }],
      });
      expect(entries[0]!.outcome).toBe('error');
      expect(entries[0]!.error).toBe('zero results without validation evidence');
    });

    it('row 8: a validated zero with no observed and no zero-card is error', async () => {
      const entries = await phase({
        adapters: [{ domain: 'dice.com', run: async () => result({ observed: 0, raw: 0, validated: true }) }],
      });
      expect(entries[0]!.outcome).toBe('error');
    });

    it('row 8: an adapter-reported error text is carried on the entry', async () => {
      const entries = await phase({
        adapters: [{ domain: 'remoteok.com', run: async () => result({ error: 'unexpected response shape' }) }],
      });
      expect(entries[0]).toMatchObject({ outcome: 'error', error: 'unexpected response shape' });
    });

    it('augments the run ctx with the shared budget end and the LIVE clock (the query-page fan-out deadline inputs)', async () => {
      // The runner is the ONLY production site that supplies deadlineAt/nowMs (search.service passes a bare
      // AdapterCtx). A query-page adapter reads ctx.nowMs()/ctx.deadlineAt to bound its fan-out; without the
      // augmentation those reads are undefined and the adapter crashes. Pin the augmentation directly.
      let seen: AdapterRunCtx | undefined;
      await phase({
        adapters: [{ domain: 'dice.com', run: async (ctx) => { seen = ctx; return result({ hits: [hit()] }); } }],
        now: () => 5_000, deadlineAt: 9_000,
      });
      expect(seen!.deadlineAt).toBe(9_000);
      expect(seen!.nowMs()).toBe(5_000);
    });

    it('an adapter that reports budget-exhausted (its own fan-out cut by the shared deadline) -> budget-exhausted entry, recorded, no hits', async () => {
      // A query-page fan-out that hits the shared deadline returns this signal instead of a partial result; the
      // runner must map it to the budget-exhausted outcome (not error), record it, and contribute no hits.
      const st = fakeState();
      const entries = await phase({
        adapters: [{ domain: 'dice.com', run: async () => ({ outcome: 'budget-exhausted' }) }],
        state: st,
      });
      expect(entries[0]).toMatchObject({ domain: 'dice.com', outcome: 'budget-exhausted', observed: 0, raw: 0, found: 0, error: 'adapter budget exhausted' });
      expect(st.calls[0]).toMatchObject({ outcome: 'budget-exhausted', error: 'adapter budget exhausted' });
    });

    it('an unrecognised outcome signal falls to error (positive classification, never silently ok)', async () => {
      const entries = await phase({
        adapters: [{ domain: 'dice.com', run: async () => ({ outcome: 'rate-limited' }) as never }],
      });
      expect(entries[0]!.outcome).toBe('error');
    });
  });

  describe('selection and order', () => {
    it('runs adapters in ADAPTER_ORDER, not the order given', async () => {
      const order: string[] = [];
      const mk = (domain: string): SearchAdapter => ({ domain, run: async () => { order.push(domain); return result({ hits: [hit()] }); } });
      await phase({ adapters: [mk('builtin.com'), mk('dice.com'), mk('remoteok.com')] });
      expect(order).toEqual(['remoteok.com', 'dice.com', 'builtin.com']);
    });

    it('an adapter whose site the user did not select is skipped with no entry and no record', async () => {
      const st = fakeState();
      const entries = await phase({ adapters: [{ domain: 'dice.com', run: async () => result({ hits: [hit()] }) }], sites: ['remoteok.com'], state: st });
      expect(entries).toEqual([]);
      expect(st.calls).toEqual([]);
    });

    it('sites are matched through normalizeSite', async () => {
      const entries = await phase({ adapters: [{ domain: 'dice.com', run: async () => result({ hits: [hit()] }) }], sites: ['https://www.dice.com/jobs?q=1'] });
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ domain: 'dice.com', outcome: 'ok' });
    });

    it('simplify.jobs runs only when its cached probe verdict is positive', async () => {
      const mk = (): SearchAdapter => ({ domain: 'simplify.jobs', run: async () => result({ hits: [hit()] }) });
      const positive = await phase({ adapters: [mk()], sites: ['simplify.jobs'], state: fakeState({ 'simplify.jobs': { probeOk: true } }) });
      expect(positive.map((e) => e.domain)).toEqual(['simplify.jobs']);
      const negative = await phase({ adapters: [mk()], sites: ['simplify.jobs'], state: fakeState({ 'simplify.jobs': { probeOk: false } }) });
      expect(negative).toEqual([]);
      const never = await phase({ adapters: [mk()], sites: ['simplify.jobs'], state: fakeState() });
      expect(never).toEqual([]);
    });

    it('a lane adapter with no lane browser records error "no lane" and never runs', async () => {
      let ran = false;
      const st = fakeState();
      const entries = await phase({
        adapters: [{ domain: 'linkedin.com', lane: true, run: async () => { ran = true; return result({ hits: [hit()] }); } }],
        state: st, // deps.lane defaults to null
      });
      expect(ran).toBe(false);
      expect(entries[0]).toMatchObject({ domain: 'linkedin.com', outcome: 'error', error: 'no lane' });
      expect(st.calls[0]).toMatchObject({ outcome: 'error', error: 'no lane' });
    });
  });

  describe('budget and lane accounting', () => {
    it('a lane adapter queued when the deadline passes -> lane-busy; the queue-wait counts in durationMs', async () => {
      const lane = {} as LaneReader;
      let tB = 0;
      let resolveHold!: (r: AdapterResult) => void;
      const hold = new Promise<AdapterResult>((r) => { resolveHold = r; });
      // Phase A holds the lane; its own budget is far away.
      const a = runAdapterPhase({
        searchId: 1, windowStart: WINDOW_START, sites: ['linkedin.com'], ctx: ctx(),
        adapters: [{ domain: 'linkedin.com', lane: true, run: () => hold }], state: fakeState(),
        deps: { fetch: globalThis.fetch, lane, now: () => 0, deadlineAt: 600_000 }, onEntry: () => undefined,
      }).then((r) => r.entries);
      // Phase B queues behind A with a short budget.
      const b = runAdapterPhase({
        searchId: 1, windowStart: WINDOW_START, sites: ['greenhouse.io'], ctx: ctx(),
        adapters: [{ domain: 'greenhouse.io', lane: true, run: async () => result({ hits: [hit()] }) }], state: fakeState(),
        deps: { fetch: globalThis.fetch, lane, now: () => tB, deadlineAt: 100 }, onEntry: () => undefined,
      }).then((r) => r.entries);
      tB = 200; // B's budget expires while greenhouse is still queued
      resolveHold(result({ hits: [hit()] }));
      const [ea, eb] = await Promise.all([a, b]);
      expect(ea[0]).toMatchObject({ domain: 'linkedin.com', outcome: 'ok' });
      expect(eb[0]).toMatchObject({ domain: 'greenhouse.io', outcome: 'lane-busy', error: 'lane busy' });
      expect(eb[0]!.durationMs).toBe(200); // queue-wait is counted
    });

    it('the queue wait is interruptible by a real deadline timer while the lane holder is genuinely slow', async () => {
      const lane = {} as LaneReader;
      let slowDone = false;
      const start = Date.now();
      const a = runAdapterPhase({
        searchId: 1, windowStart: WINDOW_START, sites: ['linkedin.com'], ctx: ctx(),
        adapters: [{ domain: 'linkedin.com', lane: true, run: async () => { await new Promise((r) => setTimeout(r, 250)); slowDone = true; return result({ hits: [hit()] }); } }],
        state: fakeState(), deps: { fetch: globalThis.fetch, lane, now: () => Date.now(), deadlineAt: start + ADAPTER_BUDGET_MS }, onEntry: () => undefined,
      }).then((r) => r.entries);
      const b = runAdapterPhase({
        searchId: 1, windowStart: WINDOW_START, sites: ['greenhouse.io'], ctx: ctx(),
        adapters: [{ domain: 'greenhouse.io', lane: true, run: async () => result({ hits: [hit()] }) }],
        state: fakeState(), deps: { fetch: globalThis.fetch, lane, now: () => Date.now(), deadlineAt: Date.now() + 20 }, onEntry: () => undefined,
      }).then((r) => r.entries);
      const eb = await b;
      expect(eb[0]!.outcome).toBe('lane-busy');
      expect(slowDone).toBe(false); // the deadline signal fired while the holder was still in flight
      await a;
      expect(slowDone).toBe(true); // in flight at expiry: allowed to finish with its natural outcome
    });

    it('a waiter that gives up at the deadline keeps the lane exclusive for the holder: a later arrival must not enter while it is still in flight', async () => {
      const lane = {} as LaneReader;
      const log: string[] = [];
      let cStarted = false;
      let bRan = false;
      let releaseA!: () => void;
      const aHold = new Promise<void>((r) => { releaseA = r; });
      let markAStarted!: () => void;
      const aStarted = new Promise<void>((r) => { markAStarted = r; });
      // Phase A holds the lane until the test releases it (observable: aStarted, then the log order).
      const a = runAdapterPhase({
        searchId: 1, windowStart: WINDOW_START, sites: ['linkedin.com'], ctx: ctx(),
        adapters: [{ domain: 'linkedin.com', lane: true, run: async () => { log.push('a-start'); markAStarted(); await aHold; log.push('a-end'); return result({ hits: [hit()] }); } }],
        state: fakeState(), deps: { fetch: globalThis.fetch, lane, now: () => Date.now(), deadlineAt: Date.now() + ADAPTER_BUDGET_MS }, onEntry: () => undefined,
      }).then((r) => r.entries);
      await aStarted; // A is in flight, holding the lane
      // Phase B queues behind A with a short real deadline and gives up -> lane-busy, never running.
      const b = runAdapterPhase({
        searchId: 1, windowStart: WINDOW_START, sites: ['greenhouse.io'], ctx: ctx(),
        adapters: [{ domain: 'greenhouse.io', lane: true, run: async () => { bRan = true; return result({ hits: [hit()] }); } }],
        state: fakeState(), deps: { fetch: globalThis.fetch, lane, now: () => Date.now(), deadlineAt: Date.now() + 20 }, onEntry: () => undefined,
      }).then((r) => r.entries);
      const eb = await b;
      expect(eb[0]).toMatchObject({ domain: 'greenhouse.io', outcome: 'lane-busy' });
      expect(bRan).toBe(false);
      // Phase C arrives after B's give-up. The lane is still A's: C must queue, not enter.
      // One setImmediate tick drains every pending microtask, so a broken handoff has already shown itself.
      const c = runAdapterPhase({
        searchId: 1, windowStart: WINDOW_START, sites: ['remoteok.com'], ctx: ctx(),
        adapters: [{ domain: 'remoteok.com', lane: true, run: async () => { cStarted = true; log.push('c-run'); return result({ hits: [hit()] }); } }],
        state: fakeState(), deps: { fetch: globalThis.fetch, lane, now: () => Date.now(), deadlineAt: Date.now() + ADAPTER_BUDGET_MS }, onEntry: () => undefined,
      }).then((r) => r.entries);
      await new Promise((r) => setImmediate(r));
      expect(cStarted).toBe(false); // mutual exclusion: the lane belongs to the in-flight holder until it releases
      releaseA();
      const [ea, ec] = await Promise.all([a, c]);
      expect(ea[0]).toMatchObject({ domain: 'linkedin.com', outcome: 'ok', found: 1 }); // B's give-up did not break A's in-flight completion
      expect(ec[0]).toMatchObject({ domain: 'remoteok.com', outcome: 'ok', found: 1 }); // ...nor C's later run
      expect(log).toEqual(['a-start', 'a-end', 'c-run']); // C entered only after A released
    });

    it('an in-flight adapter at expiry finishes with its natural outcome; the never-started adapter -> budget-exhausted', async () => {
      let t = 0;
      const st = fakeState();
      const entries = await phase({
        adapters: [
          { domain: 'remoteok.com', run: async () => { t = 5_000; return result({ hits: [hit()], observed: 1, raw: 1, validated: true }); } },
          { domain: 'dice.com', run: async () => { throw new Error('must never run'); } }, // if it ran, the outcome would be error
        ],
        sites: ['remoteok.com', 'dice.com'], state: st, now: () => t, deadlineAt: 1_000,
      });
      expect(entries[0]).toMatchObject({ domain: 'remoteok.com', outcome: 'ok' });
      expect(entries[0]!.durationMs).toBe(5_000);
      expect(entries[0]!.durationMs).toBeGreaterThan(1_000); // overrun bounded by the adapter's own cap, not the shared budget
      expect(entries[1]).toMatchObject({ domain: 'dice.com', outcome: 'budget-exhausted', durationMs: 0 });
      expect(st.calls.map((c) => c.outcome)).toEqual(['ok', 'budget-exhausted']);
    });
  });

  describe('increment rule (only error and stale move consecutive_failures)', () => {
    let f: Fixture;
    let store: SqliteAdapterStateStore;
    let t: number;
    let searchId: number;

    beforeEach(async () => {
      f = await makeFixture();
      t = 0;
      store = new SqliteAdapterStateStore(f.handle.db, () => new Date(t));
      searchId = f.handle.db.insert(searches).values({ name: 'n', queries: 'q', sites: 's', createdAt: new Date(t), updatedAt: new Date(t) }).returning({ id: searches.id }).get()!.id;
      // Seed every board at 5 consecutive failures: an increment must reach 6, an ok reset must reach 0, a neutral outcome must stay at 5.
      for (const domain of ADAPTER_ORDER) {
        f.handle.db.insert(searchAdapterState).values({ searchId, domain, consecutiveFailures: 5, lastError: 'seed', updatedAt: new Date(t) }).run();
      }
    });
    afterEach(() => f.cleanup());

    it('a full run over all seven outcomes: only the error and stale entries moved the count', async () => {
      const lane = {} as LaneReader;
      let resolveLinkedin!: (r: { outcome: 'no-session' }) => void;
      const hold = new Promise<{ outcome: 'no-session' }>((r) => { resolveLinkedin = r; });
      // Phase A (long budget): no-session, error, window-overflow, ok, stale - in ADAPTER_ORDER.
      const a = runAdapterPhase({
        searchId, windowStart: WINDOW_START, sites: ['linkedin.com', 'remoteok.com', 'dice.com', 'builtin.com', 'weworkremotely.com'], ctx: ctx(),
        adapters: [
          { domain: 'linkedin.com', lane: true, run: () => hold },
          { domain: 'remoteok.com', run: async () => { throw new Error('HTTP 500'); } },
          { domain: 'dice.com', filterOptions: [3_600_000], run: async () => result({ hits: [hit()] }) },
          { domain: 'builtin.com', run: async () => result({ hits: [hit()] }) },
          { domain: 'weworkremotely.com', feed: true, run: async () => result({ staleNewest: new Date(WINDOW_START.getTime() - 3_600_000) }) },
        ],
        state: store, deps: { fetch: globalThis.fetch, lane, now: () => t, deadlineAt: 600_000 }, onEntry: () => undefined,
      }).then((r) => r.entries);
      // Phase B (100ms budget) queues greenhouse behind linkedin, then never starts dice: lane-busy + budget-exhausted.
      const b = runAdapterPhase({
        searchId, windowStart: WINDOW_START, sites: ['greenhouse.io', 'dice.com'], ctx: ctx(),
        adapters: [
          { domain: 'greenhouse.io', lane: true, run: async () => result({ hits: [hit()] }) },
          { domain: 'dice.com', run: async () => result({ hits: [hit()] }) },
        ],
        state: store, deps: { fetch: globalThis.fetch, lane, now: () => t, deadlineAt: 100 }, onEntry: () => undefined,
      }).then((r) => r.entries);
      t = 200; // B's budget expires while greenhouse is still queued behind linkedin
      resolveLinkedin({ outcome: 'no-session' });
      const [ea, eb] = await Promise.all([a, b]);
      expect(ea.map((e) => [e.domain, e.outcome])).toEqual([
        ['linkedin.com', 'no-session'], ['remoteok.com', 'error'], ['dice.com', 'window-overflow'], ['builtin.com', 'ok'], ['weworkremotely.com', 'stale'],
      ]);
      expect(eb.map((e) => [e.domain, e.outcome])).toEqual([['greenhouse.io', 'lane-busy'], ['dice.com', 'budget-exhausted']]);

      const rows = f.handle.db.select().from(searchAdapterState).where(eq(searchAdapterState.searchId, searchId)).all();
      const cf = Object.fromEntries(rows.map((r) => [r.domain, r.consecutiveFailures]));
      expect(cf).toEqual({
        'linkedin.com': 5,        // no-session: neutral, count untouched
        'greenhouse.io': 5,       // lane-busy: neutral, count untouched
        'remoteok.com': 6,        // error: incremented
        'dice.com': 5,            // window-overflow + budget-exhausted: neutral
        'builtin.com': 0,         // ok: reset
        'weworkremotely.com': 6,  // stale: incremented
        'jobicy.com': 5,          // not selected: untouched
      });
      // lastError follows the same rule: only ok clears it, only error/stale set it.
      const lastError = Object.fromEntries(rows.map((r) => [r.domain, r.lastError]));
      expect(lastError).toEqual({
        'linkedin.com': 'seed', 'greenhouse.io': 'seed', 'remoteok.com': 'HTTP 500', 'dice.com': 'seed', 'builtin.com': null, 'weworkremotely.com': expect.stringContaining('stale feed:'), 'jobicy.com': 'seed',
      });
    });
  });

  describe('incremental persistence', () => {
    let f: Fixture;
    let searchId: number;
    let runId: number;

    beforeEach(async () => {
      f = await makeFixture();
      searchId = f.handle.db.insert(searches).values({ name: 'n', queries: 'q', sites: 's', createdAt: NOW, updatedAt: NOW }).returning({ id: searches.id }).get()!.id;
      runId = f.handle.db.insert(searchRuns).values({ searchId, trigger: 'manual', state: 'done', startedAt: NOW }).returning({ id: searchRuns.id }).get()!.id;
    });
    afterEach(() => f.cleanup());

    it('onEntry fires per completed adapter: entry #1 is already on the run row when #2 fails', async () => {
      const read = () => f.handle.db.select({ adapterResults: searchRuns.adapterResults }).from(searchRuns).where(eq(searchRuns.id, runId)).get()!.adapterResults;
      const persisted: AdapterEntry[] = [];
      let rowWhenSecondArrived: AdapterResults | null = null;
      const onEntry = (e: AdapterEntry) => {
        if (persisted.length === 1) rowWhenSecondArrived = JSON.parse(read()!) as AdapterResults; // must already hold #1
        persisted.push(e);
        f.handle.db.update(searchRuns).set({ adapterResults: JSON.stringify({ windowStart: WINDOW_START.toISOString(), entries: persisted }) }).where(eq(searchRuns.id, runId)).run();
      };
      const entries = await phase({
        adapters: [
          { domain: 'remoteok.com', run: async () => result({ hits: [hit()], observed: 1, raw: 1, validated: true }) },
          { domain: 'dice.com', run: async () => { throw new Error('HTTP 500'); } },
        ],
        state: fakeState(), onEntry,
      });
      expect(entries.map((e) => e.outcome)).toEqual(['ok', 'error']); // the throw never lost entry #1
      expect(rowWhenSecondArrived!.entries.map((e) => e.domain)).toEqual(['remoteok.com']);
      expect((JSON.parse(read()!) as AdapterResults).entries.map((e) => [e.domain, e.outcome])).toEqual([['remoteok.com', 'ok'], ['dice.com', 'error']]);
    });
  });

  describe('hits return and guarded hooks (task 6 wiring)', () => {
    it('the phase returns the ok adapters\' hits for the caller to merge with AI hits; stale and error contribute none', async () => {
      const res = await runAdapterPhase({
        searchId: 1, windowStart: WINDOW_START, sites: ['remoteok.com', 'weworkremotely.com', 'dice.com'], ctx: ctx(),
        adapters: [
          { domain: 'remoteok.com', run: async () => result({ hits: [hit('https://boards.example.com/j/1'), hit('https://boards.example.com/j/2')], observed: 2, raw: 2 }) },
          { domain: 'weworkremotely.com', feed: true, run: async () => result({ hits: [hit('https://boards.example.com/j/3')], staleNewest: new Date(WINDOW_START.getTime() - 3_600_000) }) },
          { domain: 'dice.com', run: async () => { throw new Error('HTTP 500'); } },
        ],
        state: fakeState(), deps: { fetch: globalThis.fetch, lane: null, now: () => T0, deadlineAt: T0 + ADAPTER_BUDGET_MS }, onEntry: () => undefined,
      });
      // Entries come back in ADAPTER_ORDER (remoteok, dice, weworkremotely), not registration order; only the ok adapter's hits are returned.
      expect(res.entries.map((e) => [e.domain, e.outcome])).toEqual([['remoteok.com', 'ok'], ['dice.com', 'error'], ['weworkremotely.com', 'stale']]);
      expect(res.hits.map((h) => h.url)).toEqual(['https://boards.example.com/j/1', 'https://boards.example.com/j/2']);
    });

    it('a throwing state store never aborts the phase: every adapter still runs, and both entries and both onEntry calls survive', async () => {
      const warns = vi.spyOn(Logger.prototype, 'warn');
      const ran: string[] = [];
      const seen: string[] = [];
      const store: AdapterStateStore = {
        get: () => { throw new Error('db is down'); },
        setProbe: () => undefined,
        record: () => { throw new Error('db is down'); },
        warnings: () => [],
      };
      try {
        const res = await runAdapterPhase({
          searchId: 1, windowStart: WINDOW_START, sites: ['remoteok.com', 'dice.com'], ctx: ctx(),
          adapters: [
            { domain: 'remoteok.com', run: async () => { ran.push('remoteok.com'); return result({ hits: [hit()] }); } },
            { domain: 'dice.com', run: async () => { ran.push('dice.com'); return result({ hits: [hit('https://boards.example.com/j/2')] }); } },
          ],
          state: store, deps: { fetch: globalThis.fetch, lane: null, now: () => T0, deadlineAt: T0 + ADAPTER_BUDGET_MS }, onEntry: (e) => { seen.push(e.domain); },
        });
        expect(ran).toEqual(['remoteok.com', 'dice.com']); // the second adapter still ran after the first record threw
        expect(res.entries.map((e) => e.domain)).toEqual(['remoteok.com', 'dice.com']);
        expect(res.hits).toHaveLength(2);
        expect(seen).toEqual(['remoteok.com', 'dice.com']);
        expect(warns).toHaveBeenCalledWith(expect.objectContaining({ event: 'search-adapter-state-failed', stage: 'get' }));
        expect(warns).toHaveBeenCalledWith(expect.objectContaining({ event: 'search-adapter-state-failed', domain: 'remoteok.com', stage: 'record' }));
      } finally {
        warns.mockRestore();
      }
    });

    it('a throwing onEntry never aborts the phase: both adapters complete and both entries are returned', async () => {
      const warns = vi.spyOn(Logger.prototype, 'warn');
      try {
        const res = await runAdapterPhase({
          searchId: 1, windowStart: WINDOW_START, sites: ['remoteok.com', 'dice.com'], ctx: ctx(),
          adapters: [
            { domain: 'remoteok.com', run: async () => result({ hits: [hit()] }) },
            { domain: 'dice.com', run: async () => result({ hits: [hit('https://boards.example.com/j/2')] }) },
          ],
          state: fakeState(), deps: { fetch: globalThis.fetch, lane: null, now: () => T0, deadlineAt: T0 + ADAPTER_BUDGET_MS }, onEntry: () => { throw new Error('run row write failed'); },
        });
        expect(res.entries.map((e) => e.outcome)).toEqual(['ok', 'ok']);
        expect(res.hits).toHaveLength(2);
        expect(warns).toHaveBeenCalledWith(expect.objectContaining({ event: 'search-adapter-state-failed', stage: 'onEntry' }));
      } finally {
        warns.mockRestore();
      }
    });
  });

  describe('logging', () => {
    it('every non-ok outcome emits search-adapter-failed with the outcome; ok emits nothing', async () => {
      const warns = vi.spyOn(Logger.prototype, 'warn');
      try {
        await phase({
          adapters: [
            { domain: 'remoteok.com', run: async () => { throw new Error('HTTP 500'); } },
            { domain: 'dice.com', filterOptions: [3_600_000], run: async () => result() },
            { domain: 'builtin.com', run: async () => result({ hits: [hit()] }) },
          ],
        });
        expect(warns).toHaveBeenCalledTimes(2);
        expect(warns).toHaveBeenCalledWith(expect.objectContaining({ event: 'search-adapter-failed', domain: 'remoteok.com', outcome: 'error', error: 'HTTP 500' }));
        expect(warns).toHaveBeenCalledWith(expect.objectContaining({ event: 'search-adapter-failed', domain: 'dice.com', outcome: 'window-overflow' }));
        expect(warns.mock.calls.filter((c) => (c[0] as { domain?: string }).domain === 'builtin.com')).toEqual([]);
      } finally {
        warns.mockRestore();
      }
    });
  });
});
