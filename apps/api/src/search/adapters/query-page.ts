// Shared query-page machinery for board adapters (idea 15 task 8 fix): the page classification and the
// zero/validated aggregation live here ONCE so the boards cannot drift (the feed.ts precedent). What
// genuinely differs per board - markers, card parsing, URL - is the QueryPageBoard parameterisation; no
// more boards than these two exist today, so nothing beyond it is abstracted (ponytail: extraction stops at
// the first rung that holds - a third board's differences become parameters here, not a framework).
import { roundUpFilter } from '../window';
import { fetchFeedText, windowByPostedAt } from './feed';
import type { AdapterHit, AdapterResult, AdapterRunCtx } from './types';

/** The per-board differences of a query-page adapter. */
export interface QueryPageBoard {
  domain: string;
  /** The board's server-side date-filter spans (ms), ascending; the runner window-overflows past the max. */
  filterOptions: number[];
  /** The card-container marker; the page is split on it to delimit card windows. */
  cardMarker: string;
  /** The board's pinned no-results marker: a zero-card page is a genuine zero ONLY with it. */
  zeroMarker: string;
  /** One card window -> a hit, or null when the card fails the board's shape gate. */
  toCard(card: string, nowMs: number): AdapterHit | null;
  /** First results-page URL for a query at the selected span (ms). */
  urlFor(query: string, spanMs: number): string;
}

interface Page { observed: number; candidates: AdapterHit[]; zero: boolean; valid: boolean }

/** Split the page into per-card windows at the container marker; card i's window runs to card i+1's marker
 * (the last card's runs to EOF). ponytail: marker split, no DOM parse - see the per-board regex ceiling
 * notes for what defeats it. ceiling: attribute reordering beyond the marker's exact spelling, a nested or
 * repeated marker, or a client-rendered page. upgrade path: a real parser (linkedom/parse5) if the api dep
 * set ever gains one (jsdom is a root devDep only). */
function cardWindows(html: string, marker: string): string[] {
  return html.split(marker).slice(1); // part 0 is the page chrome before the first card
}

/** Positive page classification (the brief's trust boundary): containers present AND at least one card
 * parsed -> valid. Zero containers -> valid ONLY with the pinned no-results marker (a genuine zero needs
 * positive evidence). Zero containers without the marker - login wall, layout change, bot block - and
 * containers where no card parses return null: unrecognised falls to the safe side, never to zero-success. */
function parsePage(html: string, board: QueryPageBoard, nowMs: number): Page | null {
  const windows = cardWindows(html, board.cardMarker);
  if (windows.length === 0) {
    return html.includes(board.zeroMarker) ? { observed: 0, candidates: [], zero: true, valid: true } : null;
  }
  const candidates: AdapterHit[] = [];
  for (const w of windows) {
    const hit = board.toCard(w, nowMs);
    if (hit) candidates.push(hit);
  }
  return { observed: windows.length, candidates, zero: false, valid: candidates.length > 0 };
}

/** The shared run() for query-page adapters: the window-overflow guard, the fan-out (EVERY effective
 * query, first results page only, bounded by the shared adapter-phase deadline), per-page classification
 * and the zero/validated aggregation. A fan-out cut by the deadline returns the budget-exhausted signal when
 * it collected nothing IN-WINDOW (undated cards pass windowing); a cut that collected in-window hits returns
 * an honest partial result carrying the cut error. */
export async function runQueryPage(board: QueryPageBoard, ctx: AdapterRunCtx, deps: { fetch: typeof fetch | null }): Promise<AdapterResult | { outcome: 'budget-exhausted' }> {
  const spanMs = ctx.now.getTime() - ctx.windowStart.getTime();
  const span = roundUpFilter(spanMs, board.filterOptions);
  // The runner guards this first (matrix row 2); a direct run gets the same status text, never a fetch.
  if (span === null) throw new Error('window past board filter max');
  let observed = 0;
  let raw = 0;
  let pages = 0;
  let zeroPages = 0;
  let shapeOk = true;
  let cut = false;
  const all: AdapterHit[] = [];
  // Fan-out: EVERY effective query, first results page only (the brief's rule). Any page's throw
  // propagates: the whole adapter errors and the site returns to the AI prompt (safe side).
  // The shared deadline is checked BEFORE each request (design: adapter-phase budget): without it, K queries
  // would cost K sequential capped requests and one adapter could overrun the whole phase's budget by itself.
  for (const q of ctx.queries) {
    if (ctx.nowMs() >= ctx.deadlineAt) { cut = true; break; } // budget gone: stop before the next request
    const url = board.urlFor(q, span);
    const html = await fetchFeedText(url, deps); // status-only throws: !ok, timeout, body cap, offline
    pages++;
    const page = parsePage(html, board, ctx.now.getTime());
    if (page === null) { shapeOk = false; continue; } // container-less page without the marker: nothing to count
    observed += page.observed; // counts stay honest even for a page that fails validation
    raw += page.candidates.length;
    if (!page.valid) { shapeOk = false; continue; } // containers present but no card parsed: layout change
    if (page.zero) zeroPages++;
    all.push(...page.candidates);
  }
  // The windowed hits are computed ONCE and decide BOTH the returned hits and the cut signal: the runner's
  // matrix decides ok-vs-error on the POST-window hits (row 7), so the signal must too. A cut that collected
  // nothing IN-WINDOW has no honest aggregation to offer: report the signal, never a fake zero - a truncated
  // fan-out whose cards are ALL out-of-window is a truncation, not a complete success (F-R2C1). Undated cards
  // (postedAt null) pass windowing, so the signal fires only when every fetched card is parseably out-of-window.
  const kept = windowByPostedAt(all, ctx.windowStart);
  if (cut && kept.length === 0) return { outcome: 'budget-exhausted' };
  return {
    // hits are returned even when a sibling page failed validation: the runner's matrix row 6 (hits > 0 ->
    // ok) precedes validation, and jobs from a valid page are real. `validated` stays honest so the state
    // store and any future matrix row see the failure. Pinned by both boards' partial-page arms.
    hits: kept,
    observed,
    raw,
    validated: shapeOk && pages > 0, // over the pages ACTUALLY fetched
    // A genuine zero needs EVERY page accounted: all pages carried the marker and no card was seen. A cut
    // fan-out never qualifies - the unfetched pages' shapes are unknown, so a partial zero is not a zero.
    zeroCard: !cut && pages > 0 && observed === 0 && zeroPages === pages,
    staleNewest: null, // query page: never stale
    error: cut ? 'adapter budget exhausted' : shapeOk ? null : 'unexpected page shape',
  };
}
