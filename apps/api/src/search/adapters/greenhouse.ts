import { roundUpFilter } from '../window';
import { laneRead } from './runner';
import type { AdapterRunCtx, AdapterResult, LaneReader, SearchAdapter } from './types';

/**
 * Greenhouse lane adapter (idea 15 task 9), probe-first.
 *
 * LIVE probe verdict (2026-12-07, real browser lane, capture at
 * ~/reports/job-hunt/2026-12/2026-12-07/run-files/task9-probes/greenhouse-probe.txt): NEGATIVE. Anonymous
 * my.greenhouse.io/jobs/search renders the MyGreenhouse sign-in wall ("Send security code", "MyGreenhouse
 * User Agreement"); the lane carries no Greenhouse credential (its session is LinkedIn-only). The adapter is
 * still registered: the weekly verdict cache persists the negative (one lane navigation per search per week),
 * and the positive path goes live at Stage 9 when a session exists to pin the results shape from.
 */

const DOMAIN = 'greenhouse.io';
const ORIGIN = 'https://my.greenhouse.io';
const WEEK_MS = 7 * 86_400_000;
/** The board's "Date posted" filter choices: Within 1 / 5 / 10 / 30 days. */
const FILTER_OPTIONS = [86_400_000, 432_000_000, 864_000_000, 2_592_000_000];
/** Markers pinned from the live sign-in-wall capture (fixtures/greenhouse-wall.txt). */
const WALL_MARKERS = ['Send security code', 'MyGreenhouse User Agreement'];

const isWall = (text: string) => WALL_MARKERS.some((marker) => text.includes(marker));

/** Probe classifier: a pinned sign-in wall is a negative; everything else falls to the safe side (negative)
 * because the positive results shape cannot be pinned without a Greenhouse session on the lane.
 * ponytail: ceiling - no positive marker exists yet, so the verdict is negative-by-default. Upgrade path:
 * Stage 9 pins the results marker from a live session capture and extends this classifier (the spec's
 * tripwire arm goes red by design at that moment). */
export function classifyProbe(text: string): boolean {
  if (isWall(text)) return false; // pinned sign-in wall
  return false; // unrecognised -> safe side
}

// Probe and run URL are the same string today.
// ponytail: ceiling - the date-posted (Within 1/5/10/30 days) and salary/work-type/employment-type filter
// params cannot be pinned without a session, so they are omitted. Upgrade path: Stage 9 pins the spellings
// from a live capture and extends this builder (the probe read stays the bare query search).
const boardUrl = (query: string) => `${ORIGIN}/jobs/search?query=${encodeURIComponent(query)}`;

async function run(deps: { lane: LaneReader | null }, ctx: AdapterRunCtx): Promise<AdapterResult | { outcome: 'no-session' }> {
  // Offline gate (what the module provides under fakeReader): the runner guards this too; defense in depth
  // for direct runs. Zero lane reads, zero side effects.
  if (deps.lane === null) throw new Error('offline mode: lane unavailable');
  const spanMs = ctx.now.getTime() - ctx.windowStart.getTime();
  if (roundUpFilter(spanMs, FILTER_OPTIONS) === null) throw new Error('window past board filter max');
  const query = ctx.queries[0]; // first effective query only: the lane paces 30-90s per navigation
  if (query === undefined) throw new Error('no effective query');
  const url = boardUrl(query);

  // Weekly gate: re-probe when there is no verdict, the verdict is half-written, or the verdict is >= 7 days
  // old. The gate applies to ANY verdict - positives expire too (design: a cached positive whose session has
  // since died degrades to no-session on the next weekly probe).
  const cached = ctx.state.get(ctx.searchId, DOMAIN);
  if (cached === undefined || cached.probeOk === null || cached.probedAt === null || ctx.now.getTime() - cached.probedAt.getTime() >= WEEK_MS) {
    // A probe that cannot run (read failure, timeout) persists a NEGATIVE verdict: the budget rationale is
    // one lane navigation per search per week, so a failed probe must not re-run next hour.
    let ok = false;
    try {
      ok = classifyProbe((await laneRead(deps.lane, url)).text);
    } catch {
      // safe side: the persisted negative keeps the board on the AI prompt
    }
    ctx.state.setProbe(ctx.searchId, DOMAIN, ok, ctx.now);
    if (!ok) return { outcome: 'no-session' };
  } else if (cached.probeOk !== true) {
    return { outcome: 'no-session' }; // cached negative within the week: the adapter body never runs
  }

  // Run path (cached positive): re-read the board and classify the live text.
  const { text } = await laneRead(deps.lane, url);
  if (isWall(text)) return { outcome: 'no-session' }; // expired session: no mid-week re-probe, the weekly gate re-verifies
  // ponytail: ceiling - the results shape has no pinned parse (no live session capture exists), so the
  // adapter returns a conservative unvalidated result instead of fabricating hits. Upgrade path: Stage 9
  // pins the card shape from a live capture and returns validated hits; until then this stays an error entry.
  return { hits: [], observed: 0, raw: 0, validated: false, staleNewest: null, error: 'results shape unverified (live capture pending)' };
}

export function createGreenhouseAdapter(deps: { lane: LaneReader | null }): SearchAdapter {
  return { domain: DOMAIN, lane: true, filterOptions: FILTER_OPTIONS, run: (ctx) => run(deps, ctx) };
}