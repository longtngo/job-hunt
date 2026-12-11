// The board-adapter contract for the time-windowed search (idea 15 design). Pure types, no I/O.
import type { AdapterOutcome } from '@jh/shared';

/** What every adapter receives for one run. `windowStart`/`now` are the run's computed window (Task 2). */
export interface AdapterCtx { queries: string[]; /** The search's own first query (trimmed), absent when it has none: `queries` falls back to titles/work mode/locations, which a keyword search must not mistake for the user's words. */ ownQuery?: string; titles: string; locations: string[]; workMode?: string; windowStart: Date; now: Date }

/**
 * What `SearchAdapter.run` receives: the run ctx plus the identity handles a probe-gated lane adapter needs
 * (task 9) and the shared adapter-phase budget. The runner augments at its single call site; feed adapters
 * ignore the extra fields. `deadlineAt` is the absolute epoch-ms the phase budget ends; `nowMs` is the LIVE
 * clock (ctx.now is the frozen run-start Date and must NOT be used to measure elapsed time). A multi-query
 * fan-out (query-page) checks `nowMs() >= deadlineAt` before each request so its overrun is bounded by ONE
 * capped request, not K sequential capped requests (design: adapter-phase budget).
 */
export type AdapterRunCtx = AdapterCtx & { searchId: number; state: AdapterStateStore; deadlineAt: number; nowMs: () => number };

/** One job card an adapter validated against its board's real shape. */
export interface AdapterHit { url: string; title: string; company: string | null; location: string | null; workMode: string | null; salary: string | null; snippet: string; postedAt: string | null }

/**
 * What an adapter returns. `observed` is counted BEFORE query/window filtering (positive evidence for a genuine
 * zero); `raw` is the unfiltered feed size; `validated` says the results shape was checked against the board;
 * `zeroCard` is a board-specific genuine-empty marker; `staleNewest` is the newest item's date for feed adapters.
 */
export interface AdapterResult { hits: AdapterHit[]; observed: number; raw: number; validated: boolean; zeroCard?: boolean; staleNewest: Date | null; error: string | null }

/**
 * A board adapter. `lane`: runs through the shared logged-in browser lane (LinkedIn). `feed`: RSS/API feed, the only
 * kind the stale guard applies to - query-search pages are NEVER stale. `filterOptions`: the board's date-filter
 * spans in ms; the runner skips the adapter when the window exceeds all of them. `run` returns a signal object
 * instead of a result for the two recognized non-result outcomes - `{outcome:'no-session'}` when the lane has no
 * session, `{outcome:'budget-exhausted'}` when the adapter's own fan-out hit the shared deadline - or throws with a
 * sanitized status message (never a response body). Any other `{outcome:...}` falls to error at the runner.
 */
export interface SearchAdapter { domain: string; lane?: boolean; feed?: boolean; filterOptions?: number[]; run(ctx: AdapterRunCtx): Promise<AdapterResult | { outcome: 'no-session' | 'budget-exhausted' }> }

/** One anchor link on a lane-read page: absolute href and collapsed visible text, in DOM order (task 9 r1). */
export interface LaneLink { href: string; text: string }

/** The shared browser lane: one queued read at a time. `withLinks` (task 9 r1) / `withCards`: opt in to also receive the page's
 * anchor links / search result cards; the LinkedIn browser honours the flags, a lane implementation without the capability ignores them
 * (the field stays absent, and the adapters that need URLs treat that as an unparseable page). */
export interface LaneReader { read(url: string, signal: AbortSignal, opts?: { withLinks?: boolean; withCards?: boolean }): Promise<{ text: string; links?: LaneLink[]; cards?: LaneCard[] }> }

/** One LinkedIn search result card (raw page text: the location keeps its "(Remote)" suffix). `withCards` opts in; a lane without the capability leaves `cards` absent. */
export interface LaneCard { id: string; title: string; company: string | null; location: string | null; posted: string | null; salary: string | null; /** After the visible fallback notice: a similar job, not a result. */ similar?: true }

/** Adapter health per (search, domain), backed by `search_adapter_state`. */
export interface AdapterStateStore {
  get(searchId: number, domain: string): { consecutiveFailures: number; lastError: string | null; probeOk: boolean | null; probedAt: Date | null } | undefined;
  setProbe(searchId: number, domain: string, ok: boolean, at: Date): void;
  /** The increment rule lives HERE and only here: ok resets to 0; error/stale increment; every other outcome leaves the count. */
  record(searchId: number, domain: string, outcome: AdapterOutcome, error: string | null): void;
  warnings(searchId: number): { domain: string; warning: boolean }[]; // warning = consecutiveFailures >= 3
}
