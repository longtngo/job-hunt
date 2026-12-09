import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AdapterEntry } from '@jh/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searches } from '../../db/schema';
import { makeFixture, type Fixture } from '../../jobs/test-helpers';
import { SqliteAdapterStateStore } from './adapter-state';
import { classifyProbe, createGreenhouseAdapter } from './greenhouse';
import { ADAPTER_BUDGET_MS, LANE_CAP_MS, runAdapterPhase } from './runner';
import { createWwrAdapter } from './wwr';
import type { AdapterHit, AdapterRunCtx, AdapterStateStore, LaneReader, SearchAdapter } from './types';

// The 48h window convention from runner.spec. The fixed clock makes the weekly gate exact: WEEK_MS is the
// boundary, so the >= arms below are 1ms-precise on both sides.
const WINDOW_START = new Date('2026-12-05T00:00:00.000Z');
const NOW = new Date('2026-12-07T00:00:00.000Z');
const T0 = 1_000;
const WEEK_MS = 7 * 86_400_000;
const DAY_MS = 86_400_000;

function ctx(over: Partial<AdapterRunCtx> = {}): AdapterRunCtx {
  return { queries: ['engineer'], titles: 'engineer', locations: ['US'], windowStart: WINDOW_START, now: NOW, searchId: 1, state: fakeState(), deadlineAt: Number.MAX_SAFE_INTEGER, nowMs: () => 0, ...over };
}

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');

// The live sign-in-wall capture (task9-probes/greenhouse-probe.txt, 2026-12-07, real browser lane):
// anonymous my.greenhouse.io renders the MyGreenhouse sign-in page, never results.
const WALL = fixture('greenhouse-wall.txt');
// Synthetic non-wall text: results-ish shapes are NOT pinnable today (no session exists), so they classify
// to the safe-side negative until Stage 9 pins a results marker from a live capture.
const RESULTS_LIKE = 'Found 254,716 jobs\nSenior Engineer\nAcme Corp\nRemote\nPosted 2 days ago';
// The probe URL and (until Stage 9 pins the filter params) the run URL are the same string; the arms
// below discriminate probe-vs-run by call count and result shape, never by URL.
const PROBE_URL = 'https://my.greenhouse.io/jobs/search?query=engineer';

function fakeState(seed?: { probeOk: boolean | null; probedAt: Date | null }): AdapterStateStore & { probes: { searchId: number; domain: string; ok: boolean; at: Date }[] } {
  const probes: { searchId: number; domain: string; ok: boolean; at: Date }[] = [];
  const cached = seed === undefined ? undefined : { consecutiveFailures: 0, lastError: null, probeOk: seed.probeOk, probedAt: seed.probedAt };
  return {
    probes,
    get: () => cached,
    setProbe: (searchId, domain, ok, at) => { probes.push({ searchId, domain, ok, at }); },
    record: () => undefined,
    warnings: () => [],
  };
}

/** A lane stub recording every read (url + signal) and answering from the router. The slow arms pass a
 * never-resolving router: the cap must fire even though the stub ignores the abort signal. */
function laneStub(answer: (url: string) => string | Promise<string>): LaneReader & { urls: string[]; signals: AbortSignal[] } {
  const urls: string[] = [];
  const signals: AbortSignal[] = [];
  return {
    urls,
    signals,
    read: async (url, signal) => { urls.push(url); signals.push(signal); return { text: await answer(url) }; },
  };
}

/** m23 shape: `fetch` and `lane` are REQUIRED parameters - this helper never falls back to globalThis.fetch
 * and never reaches a real network or browser on an omitted arg. */
function phase(args: {
  adapters: SearchAdapter[]; windowStart?: Date; ctx?: AdapterRunCtx; state?: AdapterStateStore;
  fetch: typeof fetch | null; lane: LaneReader | null;
}): Promise<{ entries: AdapterEntry[]; hits: AdapterHit[] }> {
  const windowStart = args.windowStart ?? WINDOW_START;
  return runAdapterPhase({
    searchId: 1,
    windowStart,
    sites: args.adapters.map((a) => a.domain),
    ctx: args.ctx ?? ctx({ windowStart }),
    adapters: args.adapters,
    state: args.state ?? fakeState(),
    deps: { fetch: args.fetch, lane: args.lane, now: () => T0, deadlineAt: T0 + ADAPTER_BUDGET_MS },
    onEntry: () => undefined,
  });
}

const yesterday = new Date(NOW.getTime() - DAY_MS);

describe('greenhouse adapter (probe-first lane)', () => {
  describe('probe matrix (the weekly gate applies to ANY cached verdict - 6b r3)', () => {
    it('never probed -> the probe runs first; the wall capture classifies negative and persists it', async () => {
      const st = fakeState(); // get -> undefined
      const lane = laneStub(() => WALL);
      const r = await createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
      expect(r).toEqual({ outcome: 'no-session' });
      expect(lane.urls).toEqual([PROBE_URL]); // the probe read only: the run body never ran
      expect(st.probes).toEqual([{ searchId: 1, domain: 'greenhouse.io', ok: false, at: NOW }]);
      expect(lane.signals[0]).toBeInstanceOf(AbortSignal); // the read is cancellable
    });

    it('positive < 7d -> the adapter runs, no probe (the run read decides)', async () => {
      const st = fakeState({ probeOk: true, probedAt: yesterday });
      // RESULTS_LIKE is the discriminator: had a probe run, classifyProbe(RESULTS_LIKE) is false today
      // (safe side) and the result would be no-session. Getting the run-path result proves no probe ran.
      const lane = laneStub(() => RESULTS_LIKE);
      const r = await createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
      expect(r).toMatchObject({ validated: false, hits: [], observed: 0, raw: 0, staleNewest: null, error: 'results shape unverified (live capture pending)' });
      expect(lane.urls).toEqual([PROBE_URL]); // the run read (same URL until Stage 9 pins the filter params)
      expect(st.probes).toEqual([]); // no re-probe inside the week
    });

    it('positive >= 7d -> re-probe (the gate is not positive-only)', async () => {
      const st = fakeState({ probeOk: true, probedAt: new Date(NOW.getTime() - WEEK_MS) }); // exactly 7d
      const lane = laneStub(() => WALL);
      const r = await createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
      expect(r).toEqual({ outcome: 'no-session' });
      expect(lane.urls).toEqual([PROBE_URL]); // the probe; the wall flips the verdict, the run body never ran
      expect(st.probes).toEqual([{ searchId: 1, domain: 'greenhouse.io', ok: false, at: NOW }]);
    });

    it('negative < 7d -> no-session and the adapter body is NEVER invoked (no lane read at all)', async () => {
      const st = fakeState({ probeOk: false, probedAt: yesterday });
      const lane = laneStub(() => WALL);
      const r = await createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
      expect(r).toEqual({ outcome: 'no-session' });
      expect(lane.urls).toEqual([]);
      expect(st.probes).toEqual([]); // the cached verdict is honored, not refreshed
    });

    it('negative >= 7d -> re-probe (the gate is not negative-only either)', async () => {
      const st = fakeState({ probeOk: false, probedAt: new Date(NOW.getTime() - WEEK_MS) }); // exactly 7d
      const lane = laneStub(() => RESULTS_LIKE);
      const r = await createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
      expect(r).toEqual({ outcome: 'no-session' }); // the re-probe ran; no positive marker is pinnable yet
      expect(lane.urls).toEqual([PROBE_URL]);
      expect(st.probes).toHaveLength(1);
    });

    it('the 7-day boundary is inclusive on both sides: exactly 7d re-probes, 7d-1ms does not', async () => {
      // The >= arm is pinned by the two arms above (positive/negative exactly 7d re-probe); this pins the
      // miss direction: one millisecond inside the week must NOT re-probe a negative.
      const st = fakeState({ probeOk: false, probedAt: new Date(NOW.getTime() - WEEK_MS + 1) });
      const lane = laneStub(() => WALL);
      const r = await createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
      expect(r).toEqual({ outcome: 'no-session' });
      expect(lane.urls).toEqual([]);
    });

    it('a half-written row (verdict without timestamp, or timestamp without verdict) re-probes', async () => {
      for (const seed of [{ probeOk: true, probedAt: null }, { probeOk: null, probedAt: yesterday }] as const) {
        const st = fakeState(seed);
        const lane = laneStub(() => WALL);
        const r = await createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
        expect(r).toEqual({ outcome: 'no-session' });
        expect(lane.urls).toEqual([PROBE_URL]); // the gate fired on the missing half
        expect(st.probes).toHaveLength(1);
      }
    });
  });

  describe('probe classification (positive-form)', () => {
    it('pinned wall markers -> negative; every other shape is a safe-side negative today', () => {
      expect(classifyProbe(WALL)).toBe(false); // both pinned markers occur in the live capture
      // Stage 9 tripwire: when the results marker is pinned from a live session capture and this flips,
      // the arm goes red BY DESIGN - that is the moment the positive path goes live.
      expect(classifyProbe(RESULTS_LIKE)).toBe(false);
      expect(classifyProbe('')).toBe(false);
      expect(classifyProbe('Access denied - bot detected')).toBe(false); // unrecognised -> safe side
    });

    it('a probe read failure or timeout -> a persisted negative verdict and no-session (never a throw)', async () => {
      const st = fakeState();
      const lane = laneStub(() => { throw new Error('net::ERR_CONNECTION_RESET'); });
      const r = await createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
      expect(r).toEqual({ outcome: 'no-session' });
      expect(st.probes).toEqual([{ searchId: 1, domain: 'greenhouse.io', ok: false, at: NOW }]);
    });

    it('a lane read that never resolves is capped at LANE_CAP_MS: the signal fires and the probe degrades to negative', async () => {
      // Rule 8: one genuinely slow arm, sized against the exported cap, on a stub that IGNORES the signal -
      // the race guard must fire on its own.
      vi.useFakeTimers();
      try {
        const st = fakeState();
        const lane = laneStub(() => new Promise<string>(() => undefined));
        const p = createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
        const done = expect(p).resolves.toEqual({ outcome: 'no-session' }); // handler attached before the timer fires
        await vi.advanceTimersByTimeAsync(LANE_CAP_MS);
        await done;
        expect(lane.signals[0].aborted).toBe(true); // the abort fired even though the stub ignores it
        expect(st.probes).toEqual([{ searchId: 1, domain: 'greenhouse.io', ok: false, at: NOW }]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('run path (cached positive)', () => {
    it('expired session: the run read shows the wall -> no-session (the verdict refresh waits for the weekly gate)', async () => {
      const st = fakeState({ probeOk: true, probedAt: yesterday });
      const lane = laneStub(() => WALL);
      const r = await createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
      expect(r).toEqual({ outcome: 'no-session' });
      expect(st.probes).toEqual([]); // design: no mid-week re-probe; the weekly gate re-verifies
    });

    it('a run-path read timeout propagates as lane read timeout (the runner records an error entry)', async () => {
      vi.useFakeTimers();
      try {
        const st = fakeState({ probeOk: true, probedAt: yesterday });
        const lane = laneStub(() => new Promise<string>(() => undefined));
        const p = createGreenhouseAdapter({ lane }).run(ctx({ state: st }));
        const rejected = expect(p).rejects.toThrow('lane read timeout');
        await vi.advanceTimersByTimeAsync(LANE_CAP_MS);
        await rejected;
        expect(lane.signals[0].aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('URL construction: first effective query only, percent-encoded, one page (fan-out is lane occupancy)', async () => {
      const st = fakeState({ probeOk: true, probedAt: yesterday });
      const lane = laneStub(() => RESULTS_LIKE);
      await createGreenhouseAdapter({ lane }).run(ctx({ state: st, queries: ['a b&c=d', 'ignored'] }));
      expect(lane.urls).toEqual(['https://my.greenhouse.io/jobs/search?query=a%20b%26c%3Dd']); // one read: first query only
    });

    it('no effective query -> a safe-side error before any lane read', async () => {
      const lane = laneStub(() => WALL);
      await expect(createGreenhouseAdapter({ lane }).run(ctx({ state: fakeState(), queries: [] }))).rejects.toThrow('no effective query');
      expect(lane.urls).toEqual([]);
    });
  });

  describe('window and runner integration', () => {
    it('filter overflow: a 31-day window is past every filter -> the runner skips the adapter (no lane read)', async () => {
      const lane = laneStub(() => WALL);
      const a = createGreenhouseAdapter({ lane });
      expect(a.filterOptions).toEqual([86_400_000, 432_000_000, 864_000_000, 2_592_000_000]); // Within 1/5/10/30 days
      expect(a.lane).toBe(true);
      expect(a.feed).toBeUndefined(); // query page: the stale guard never applies
      const windowStart = new Date(NOW.getTime() - 31 * DAY_MS);
      const res = await phase({ adapters: [a], windowStart, ctx: ctx({ windowStart }), fetch: null, lane });
      expect(res.entries[0]).toMatchObject({ domain: 'greenhouse.io', outcome: 'window-overflow', error: 'window past board filter max' });
      expect(lane.urls).toEqual([]); // the adapter was never invoked
    });

    it('the 30-day boundary is kept: an exactly-30-day window runs (no overflow)', async () => {
      const lane = laneStub(() => WALL);
      const st = fakeState({ probeOk: false, probedAt: yesterday });
      const windowStart = new Date(NOW.getTime() - 2_592_000_000);
      const r = await createGreenhouseAdapter({ lane }).run(ctx({ state: st, windowStart }));
      expect(r).toEqual({ outcome: 'no-session' }); // reached the gate: no overflow throw
      expect(lane.urls).toEqual([]);
    });

    it('direct run past the filter max throws the same status text (the runner normally guards first)', async () => {
      const lane = laneStub(() => WALL);
      await expect(createGreenhouseAdapter({ lane }).run(ctx({ windowStart: new Date(NOW.getTime() - 31 * DAY_MS) }))).rejects.toThrow('window past board filter max');
    });

    it('runner integration: never-probed + wall -> a no-session entry; positive + unpinned shape -> an error entry', async () => {
      const st = fakeState();
      const res = await phase({ adapters: [createGreenhouseAdapter({ lane: laneStub(() => WALL) })], fetch: null, lane: laneStub(() => WALL), state: st });
      expect(res.entries[0]).toMatchObject({ domain: 'greenhouse.io', outcome: 'no-session', error: 'no session', found: 0 });
      expect(res.hits).toEqual([]);
      const st2 = fakeState({ probeOk: true, probedAt: yesterday });
      const res2 = await phase({ adapters: [createGreenhouseAdapter({ lane: laneStub(() => RESULTS_LIKE) })], fetch: null, lane: laneStub(() => RESULTS_LIKE), state: st2 });
      expect(res2.entries[0]).toMatchObject({ outcome: 'error', error: 'results shape unverified (live capture pending)', found: 0 });
    });

    it('multi-unit failure isolation: a greenhouse no-session never loses a sibling feed adapter entry or its hits', async () => {
      // The wwr window (2026-11-15) from wwr.spec: the frozen feed's 3 in-window hits. The greenhouse span
      // is 22 days -> inside the 30-day filter max, so the adapter runs (no overflow).
      const windowStart = new Date('2026-11-15T00:00:00.000Z');
      const res = await phase({
        adapters: [createGreenhouseAdapter({ lane: laneStub(() => WALL) }), createWwrAdapter({ fetch: fetchReturning(fixture('wwr.rss')) })],
        windowStart,
        ctx: ctx({ windowStart }),
        fetch: fetchReturning(fixture('wwr.rss')),
        lane: laneStub(() => WALL),
        state: fakeState(),
      });
      // ADAPTER_ORDER puts greenhouse.io before weworkremotely.com
      expect(res.entries.map((e) => [e.domain, e.outcome])).toEqual([['greenhouse.io', 'no-session'], ['weworkremotely.com', 'ok']]);
      expect(res.hits).toHaveLength(3); // only the ok adapter's hits survive
    });
  });

  it('offline mode (deps.lane null, what the module gate provides under fakeReader): an offline error, zero lane reads', async () => {
    await expect(createGreenhouseAdapter({ lane: null }).run(ctx())).rejects.toThrow('offline mode: lane unavailable');
  });
});

function fetchReturning(body: string): typeof fetch {
  return (async () => new Response(body)) as unknown as typeof fetch;
}

describe('greenhouse adapter (probe persistence)', () => {
  // The restart arm's db fixture: a real mkdtemp database, never the prod db.
  let f: Fixture;
  let searchId: number;

  beforeEach(async () => {
    f = await makeFixture();
    searchId = f.handle.db.insert(searches).values({ name: 'n', queries: 'q', sites: 's', createdAt: NOW, updatedAt: NOW }).returning({ id: searches.id }).get()!.id;
  });
  afterEach(() => f.cleanup());

  it('restart: a FRESH store instance over the same db still honors the weekly gate (6b r3 persistence arm)', async () => {
    // The defect this pins: an in-memory probe cache would let a restart defeat the gate and re-probe
    // every run. The verdict must live in the db (search_adapter_state), readable by any new instance.
    const db = f.handle.db;
    new SqliteAdapterStateStore(db).setProbe(searchId, 'greenhouse.io', false, yesterday);
    const fresh = new SqliteAdapterStateStore(db); // simulates the restart: nothing carried over in memory
    const lane = laneStub(() => WALL);
    const r = await createGreenhouseAdapter({ lane }).run(ctx({ searchId, state: fresh }));
    expect(r).toEqual({ outcome: 'no-session' });
    expect(lane.urls).toEqual([]); // the persisted negative is honored: no probe inside the week
    // The positive side persists too: a fresh store over a positive <7d skips the probe and runs.
    fresh.setProbe(searchId, 'greenhouse.io', true, yesterday);
    const lane2 = laneStub(() => RESULTS_LIKE);
    const r2 = await createGreenhouseAdapter({ lane: lane2 }).run(ctx({ searchId, state: fresh }));
    expect(r2).toMatchObject({ validated: false }); // the run path, not no-session: the probe was skipped
    expect(lane2.urls).toHaveLength(1);
  });
});
