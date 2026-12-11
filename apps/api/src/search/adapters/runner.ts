import { Logger } from '@nestjs/common';
import type { AdapterEntry, AdapterOutcome } from '@jh/shared';
import { roundUpFilter } from '../window';
import { ADAPTER_ORDER, normalizeSite } from './registry';
import type { AdapterCtx, AdapterHit, AdapterResult, AdapterStateStore, LaneCard, LaneLink, LaneReader, SearchAdapter } from './types';

/** The shared adapter-phase budget and the per-adapter request caps (design: budget for the adapter phase).
 * Queue-wait and probe time count against the shared budget; adapters enforce their own cap internally. */
export const ADAPTER_BUDGET_MS = 600_000;
export const HTTP_CAP_MS = 30_000;
export const LANE_CAP_MS = 240_000;

/** One lane read, capped at LANE_CAP_MS. The cap both aborts the signal AND rejects on its own timer, so a
 * lane implementation that ignores the signal cannot hang the adapter phase (race guard). `withLinks` (task 9 r1) and `withCards`
 * pass through to the lane reader's opt-in anchor-link and result-card flags; the pacing/deadline logic stays in ONE copy here. */
export async function laneRead(lane: LaneReader, url: string, opts?: { withLinks?: boolean; withCards?: boolean }): Promise<{ text: string; links?: LaneLink[]; cards?: LaneCard[] }> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const capped = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { ac.abort(); reject(new Error('lane read timeout')); }, LANE_CAP_MS);
  });
  try {
    // The read lives INSIDE the try: a SYNCHRONOUS throw from lane.read must still hit the finally, or the cap
    // timer stays armed and its rejector fires at LANE_CAP_MS with no handler (unhandledRejection + a leak).
    const read = lane.read(url, ac.signal, opts);
    read.catch(() => undefined); // the race may already have settled via the cap: swallow a late rejection (abort can reject the read)
    return await Promise.race([read, capped]);
  } finally {
    clearTimeout(timer); // once the read won OR threw, the cap must never fire (an orphaned reject would be unhandled)
  }
}

const SIMPLIFY = 'simplify.jobs';
const log = new Logger('search');

// ponytail: the lane is one cancellable waiter queue per LaneReader instance (WeakMap), not a promise chain.
// The browser lane is a single shared singleton, so concurrent phases (and any other lane user) queue behind it;
// a fresh lane object per test keeps tests isolated.
// ceiling: a promise-chain handoff lets a waiter that gives up resolve the chain head at its own queue position,
// so a later arrival enters while the original holder is still in flight (mutual exclusion broken). The queue
// removes only the giver's OWN waiter; the holder's release hands off to the next LIVE waiter.
// upgrade path: swap for the lane browser's own queue handle if it ever exposes one.
interface LaneSlot { inUse: boolean; waiters: (() => void)[] }
const laneQueues = new WeakMap<LaneReader, LaneSlot>();

/** The holder releases: hand the slot to the next live waiter, or free the lane. */
function handOffLane(state: LaneSlot): void {
  const next = state.waiters.shift();
  if (next) next(); // inUse stays true: the woken waiter now holds the slot
  else state.inUse = false;
}

function acquireLane(lane: LaneReader): { entered: Promise<void>; giveUp: () => void; release: () => void } {
  const state = laneQueues.get(lane) ?? { inUse: false, waiters: [] };
  laneQueues.set(lane, state);
  if (!state.inUse) {
    state.inUse = true;
    return { entered: Promise.resolve(), giveUp: () => undefined, release: () => handOffLane(state) };
  }
  let wake!: () => void;
  const entered = new Promise<void>((resolve) => { wake = resolve; });
  const waiter = () => wake();
  state.waiters.push(waiter);
  return {
    entered,
    // Give up while still queued: remove OWN waiter only; the current holder's slot is untouched.
    giveUp: () => { const i = state.waiters.indexOf(waiter); if (i !== -1) state.waiters.splice(i, 1); },
    // Holder's release (immediate acquire, or handed the slot by handOffLane): hand off to the next live waiter.
    release: () => handOffLane(state),
  };
}

/** Wait for a lane slot; the wait signal fires at deadlineAt (the shared budget end).
 * Queued past the deadline (the timer wins, or the deadline already passed on arrival) -> no slot.
 * A giver that was ALREADY handed the slot (woken) must release it on the way out, or the lane jams. */
async function awaitLaneSlot(lane: LaneReader, deadlineAt: number, now: () => number): Promise<{ slot: boolean; release: () => void }> {
  const { entered, giveUp, release } = acquireLane(lane);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let woken = false;
  try {
    const won = await Promise.race([
      entered.then(() => { woken = true; return 'slot' as const; }),
      // the resolve callback MUST receive the sentinel: setTimeout(resolve, ...) resolves with undefined,
      // which silently kills the 'timeout' branch (found by mutation M9: the recheck was the only thing catching timer-path expiry).
      new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), Math.max(0, deadlineAt - now())); }),
    ]);
    if (won === 'timeout' || now() >= deadlineAt) {
      if (woken) release(); // handed the slot, then gave up: pass it to the next live waiter
      else giveUp(); // still queued: remove OWN waiter; the outcome is lane-busy
      return { slot: false, release: () => undefined };
    }
    return { slot: true, release };
  } finally {
    clearTimeout(timer);
  }
}

type PhaseArgs = Parameters<typeof runAdapterPhase>[0];

/** A hook throw (state store or caller callback) is logged and swallowed: the phase is total-throw, so one bad hook can never abort the
 * other adapters' runs or lose their entries. Decision (ledger m12): guards live HERE, not in the caller - a caller-side wrap around the
 * whole phase would lose every entry when one hook threw, and re-deciding outcomes in the service would duplicate this matrix. */
// The stack rides along (m17): its first line IS the message, so the log keeps the message and gains the frames.
// These strings go to log.warn only - never to a client or a persisted entry.
const hookError = (e: unknown) => (e instanceof Error ? (e.stack ?? e.message) : 'non-Error throw');

/**
 * Run every selected board adapter, sequentially, in ADAPTER_ORDER. THE single place outcomes are decided
 * (design: outcome matrix). An adapter throw never propagates out and never pauses the run: each adapter
 * completes with an entry, the entry is recorded in the state store (the increment rule lives there, once),
 * a non-ok outcome is logged, and `onEntry` fires so the caller can persist it before the next adapter runs.
 * Returns the entries plus the hits of the OK adapters only (stale/error contribute none), for the caller to merge with AI hits.
 */
export async function runAdapterPhase(a: {
  searchId: number; windowStart: Date; sites: string[]; ctx: AdapterCtx; adapters: SearchAdapter[];
  state: AdapterStateStore;
  // deps.fetch rides along for the adapters' construction (the caller passes one deps object to both; null under
  // fakeReader offline mode); the runner itself never fetches.
  deps: { fetch: typeof fetch | null; lane: LaneReader | null; now: () => number; deadlineAt: number };
  onEntry: (e: AdapterEntry) => void; // called as each adapter completes: the caller writes the adapterResults JSON on the run row
}): Promise<{ entries: AdapterEntry[]; hits: AdapterHit[] }> {
  const entries: AdapterEntry[] = [];
  const hits: AdapterHit[] = [];
  const sites = new Set(a.sites.map(normalizeSite));
  const byDomain = new Map(a.adapters.map((ad) => [normalizeSite(ad.domain), ad]));
  // simplify.jobs runs only while its cached probe verdict is positive (design: probe verdict cache); the probes themselves live inside adapters.
  let probeOk: boolean | null | undefined;
  try { probeOk = a.state.get(a.searchId, SIMPLIFY)?.probeOk; } catch (e) { log.warn({ event: 'search-adapter-state-failed', stage: 'get', error: hookError(e) }); }
  const order = probeOk === true ? [...ADAPTER_ORDER, SIMPLIFY] : [...ADAPTER_ORDER]; // a copy: ADAPTER_ORDER is readonly (m13)
  for (const domain of order) {
    const adapter = byDomain.get(domain);
    if (!adapter || !sites.has(domain)) continue; // the user did not select this site: no entry at all
    const one = await runOne(a, domain, adapter);
    entries.push(one.entry);
    if (one.entry.outcome === 'ok') hits.push(...one.hits); // only the ok adapters' hits reach the pipeline
    try { a.state.record(a.searchId, domain, one.entry.outcome, one.entry.error); } catch (e) { log.warn({ event: 'search-adapter-state-failed', domain, stage: 'record', error: hookError(e) }); }
    if (one.entry.outcome !== 'ok') log.warn({ event: 'search-adapter-failed', domain, outcome: one.entry.outcome, error: one.entry.error });
    try { a.onEntry(one.entry); } catch (e) { log.warn({ event: 'search-adapter-state-failed', domain, stage: 'onEntry', error: hookError(e) }); }
  }
  return { entries, hits };
}

async function runOne(a: PhaseArgs, domain: string, adapter: SearchAdapter): Promise<{ entry: AdapterEntry; hits: AdapterHit[] }> {
  const t0 = a.deps.now();
  const entry = (outcome: AdapterOutcome, error: string | null, r?: AdapterResult): { entry: AdapterEntry; hits: AdapterHit[] } => ({
    entry: { domain, outcome, observed: r?.observed ?? 0, raw: r?.raw ?? 0, found: r?.hits.length ?? 0, durationMs: a.deps.now() - t0, error },
    hits: outcome === 'ok' ? r?.hits ?? [] : [],
  });
  // Matrix row 1: the budget is gone before this adapter starts - it never runs.
  if (a.deps.now() >= a.deps.deadlineAt) return entry('budget-exhausted', 'adapter budget exhausted');
  // A lane adapter with no lane browser: an error, status text only.
  if (adapter.lane && a.deps.lane === null) return entry('error', 'no lane');
  // Matrix row 2: the window is past every filter the board offers - skip the adapter entirely.
  const spanMs = a.ctx.now.getTime() - a.windowStart.getTime();
  if (adapter.filterOptions !== undefined && roundUpFilter(spanMs, adapter.filterOptions) === null) {
    return entry('window-overflow', 'window past board filter max');
  }
  let release: (() => void) | undefined;
  if (adapter.lane) {
    const lane = a.deps.lane!; // non-null: the guard above returned when it was null
    const slot = await awaitLaneSlot(lane, a.deps.deadlineAt, a.deps.now);
    if (!slot.slot) return entry('lane-busy', 'lane busy'); // the queue-wait is already inside durationMs
    release = slot.release;
  }
  try {
    // The single augmentation site: the run ctx carries the identity handles plus the shared budget end and the
    // LIVE clock (deps.now), so a multi-query fan-out can bound its own overrun (query-page deadline check).
    const r = await adapter.run({ ...a.ctx, searchId: a.searchId, state: a.state, deadlineAt: a.deps.deadlineAt, nowMs: a.deps.now });
    if ('outcome' in r) {
      // Matrix row 3 + the fan-out deadline signal: recognize each BY NAME (positive classification); any other
      // signal shape falls to error with its name carried, never silently ok.
      if (r.outcome === 'no-session') return entry('no-session', 'no session');
      if (r.outcome === 'budget-exhausted') return entry('budget-exhausted', 'adapter budget exhausted');
      return entry('error', `unexpected adapter signal: ${String((r as { outcome?: unknown }).outcome)}`);
    }
    // Matrix row 5: the stale guard is feed-only - query-search pages are never stale.
    if (adapter.feed && r.staleNewest !== null && r.staleNewest.getTime() < a.windowStart.getTime()) {
      return entry('stale', `stale feed: newest ${r.staleNewest.toISOString()}, window ${a.windowStart.toISOString()}`);
    }
    // Matrix row 6. The error rides on the entry when the adapter carries one (a query-page fan-out cut with
    // in-window hits keeps ok but reports `adapter budget exhausted`): the outcome is forced here, so the
    // truncation would otherwise be invisible - ok entries are not logged, and skipAi/the increment rule key
    // on outcome, not error. Diagnostic honesty on the persisted entry, no behavior change.
    if (r.hits.length > 0) return entry('ok', r.error ?? null, r);
    if (r.validated && (r.observed > 0 || r.zeroCard === true)) return entry('ok', null, r); // Matrix row 7: a genuine zero needs positive evidence.
    return entry('error', r.error ?? 'zero results without validation evidence', r); // Matrix row 8.
  } catch (e) {
    // Matrix row 4: a throw becomes an error with the status text only - the message of an Error, never a body echoed from a non-Error throw.
    return entry('error', e instanceof Error ? e.message : 'adapter failed');
  } finally {
    release?.();
  }
}
