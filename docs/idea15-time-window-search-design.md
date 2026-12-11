# Idea 15 design: search only new posts (time-windowed search)

Status: draft for builder check, then user approval. Repo: ~/src/personal/job-hunt.
Decision record: section 15 of ~/reports/job-hunt/2026-12/2026-12-04/2026-12-04-ideas-brainstorm.md.

## Intent and why

Every search run today makes one AI web-search call asking for "posts dated in the last 14 days" regardless of the search's schedule (libs/shared/src/prompts.ts, `search:`). Measured on prod (read-only, 2026-12-06, 6 runs): 135 links found, 37 added; 50 dropped as already-seen, 28 as gone. Most of the spend re-finds old posts. Idea 15 makes each run look only at posts newer than the last run, and gets hits from the boards' own date-filtered search where an adapter exists instead of from web search.

## Scope (decided, user 2026-12-06)

The nine sites the live search selects, nothing else:

| Site | Treatment |
|------|-----------|
| linkedin.com | adapter, logged-in lane (built 2026-12-11): the search's own first query, `f_TPR` only, result cards read through the lane; details in the LinkedIn lane adapter design |
| greenhouse.io | probe-first: probe the logged-in lane for a Greenhouse session; without one it stays on the AI prompt (anonymous my.greenhouse.io/jobs/search verified 302 to sign-in, 406 on follow, 2026-12-07) |
| remoteok.com | adapter, official JSON API |
| dice.com | adapter, public HTML search |
| builtin.com | adapter, public HTML search |
| weworkremotely.com | adapter, RSS (newest-first, client-side windowing); content-stale blocker - re-probe freshness before building |
| jobs.lever.co, jobs.ashbyhq.com | stay on AI web search, now with the windowed prompt |
| simplify.jobs | probed 2026-12-10: DO NOT BUILD (23 result cards, none carries a job URL), stays on the AI prompt. Verdict: ~/reports/job-hunt/2026-12/2026-12-10/run-files/drain-item1-probe-verdict.md |

All other catalog boards are deferred to backlog idea 18 (US first). A target-company list for Lever/Ashby APIs stays a separate unconfirmed proposal.

## Goals

- Each run computes a time window and both the adapters and the AI prompt honor it.
- Adapter-covered sites are dropped from the AI prompt on runs where their adapters work.
- Adapter failure degrades to the AI prompt for the same run and never fails the run.
- Three consecutive adapter failures for one search x one board surface a warning on the search.

## Non-goals / anti-goals

- No adapters for deferred boards; no target-company list.
- No changes to dedup, pass1/pass2, liveness, cap, or the schedule mechanics - adapter hits flow through the existing pipeline unchanged.
- Anti-goal: a run that silently covers fewer sites than the search selects. Every selected site is covered every run, by adapter or by AI prompt.

## Approaches considered

- (a) Per-board adapters + windowed AI prompt - chosen; decided across the brainstorm.
- (b) Windowed prompt only, no adapters - rejected: web search reaches ATS boards poorly (measured: Ashby/Lever hits arrive only via web search today, 9 of 16 Dice links gone), and the window alone does not stop old-post spend on adapter-able boards.
- (c) Third-party job aggregator API - rejected: no coverage guarantee for these nine, new paid dependency.

## Constraints

- One search run at a time exists already (`runningRow` in search.service.ts); adapters run inside that run, sequentially.
- LinkedIn and Greenhouse adapters reuse the existing logged-in browser lane (apps/api/src/reader/linkedin-lane.ts, linkedin-browser.ts, page-reader.ts). The user accepts the account-restriction risk.
- Prod db (~/.job-hunt/long/jobs.sqlite) stays read-only for research; schema changes go through drizzle migrations like the rest of the app.

## Design

### Window computation

- Normal run: window start = `started_at` of the search's last **done** run, minus one extra schedule period (`everyHours`) as overlap. First run (no done run yet): fixed 48h (decided).
- Round the filter up, never down: pick the smallest board option whose span >= the computed window (e.g. window 30h -> LinkedIn 1-week tbs, Greenhouse "Within 5 days"). Over-fetch is removed by client-side postedAt filtering and by the existing dedup.
- Window larger than the board's largest filter option (reachable: weekly search -> ~14-day window vs LinkedIn's 1-week max; multi-week outage vs Greenhouse's 30 days): the board goes back into the AI prompt for that run (decided, user 2026-12-06). No silent under-coverage, and it reuses the existing adapter-failure fallback.
- Boards with no date signal (WWR RSS) window client-side on the job's own posted date, exactly like the decided WWR treatment.
- Manual-only searches (everyHours null) have no schedule period: overlap is zero, window start = last done run's started_at (48h if none). Builder call, 2026-12-06: an unscheduled search has no failed-run gap to cover, so the overlap term would only re-spend.
- Clock-back guard (decided, 6b r1): if the computed window start is in the future (anchor `started_at` > now, e.g. a clock step back), treat the run as a first run: fixed 48h. An inverted date range must never reach the AI prompt.
- AI prompt: replace the hardcoded "last 14 days" with the computed window (explicit date range), and list only sites whose adapters did not work this run.

### Adapter interface

New module `apps/api/src/search/adapters/`:

```ts
interface SearchAdapter {
  domain: string;              // matches a sites entry, e.g. "dice.com"
  run(ctx: { queries: string[]; titles: string; locations: string[]; workMode?: string;
             windowStart: Date; now: Date }): Promise<AdapterHit[]>;
}
type AdapterHit = { url; title; company; location; workMode; salary; snippet; postedAt: string | null };
```

- Adapter hits are mapped into the existing `SearchCall` hit shape and enter the pipeline at the same point AI hits do: dry-run dedup, sticky map, pass1, liveness, pass2, cap, `jobs.create`, searchHits rows. No pipeline changes. (`SearchHit` already carries `postedAt`, so mapping is direct.)
- `postedAt: string | null` policy (decided): hits with null `postedAt` pass through unfiltered - dropping them would be silent loss, an anti-goal - and dedup plus liveness mitigate old-post flooding (LinkedIn links are never liveness-fetched: an anonymous request only ever drew 429/999 and risks the logged-in account, so for LinkedIn only dedup and the search's time filter apply). Each adapter records `raw` (pre-window) and `found` (post-window) counts so pass-through volume is diagnosable. LinkedIn lane timestamps are relative ("2 hours ago"): parse with a fixed table (minutes/hours/days/weeks); unparseable means null.
- Adapters take injected fetch, lane and clock (the repo's SEARCH_FETCH / CLOCK injection pattern) so vitest specs run offline.
- Query fan-out (builder call, 2026-12-06; post-build fix-wave amendment, 2026-12-07): HTTP adapters run every query, first results page only - unless the shared adapter-phase deadline cuts the fan-out: it is checked BEFORE each query, so queries after the budget is gone never run. Browser-lane adapters (LinkedIn, Greenhouse) run only the first query, one page: the lane paces 30-90 s per navigation and FIFO-queues behind pipeline work, so N queries would mean tens of minutes of lane occupancy per run and N-fold restriction exposure. Fan-out is capped by the search's `cap` anyway.
- Effective queries (decided, 6b r1; trim fixed 6b r2): adapters run against the same effective queries the AI prompt uses. When `queries` is empty the service normalizes once from titles + workMode + locations - trimming each part and dropping empties before joining (prompts.ts's own fallback joins untrimmed and keeps whitespace-only strings, so the normalization is shared code feeding BOTH paths, not a copy of the template) - before adapters and the AI call. A titles-only search with sites selected is legal (SearchForm hint; the noQuery guard fails the run only when all three are empty, after trim). One normalization point, no second fallback to drift.
- Execution order (decided): LinkedIn, Greenhouse, RemoteOK, Dice, Built In, WWR. Sequential, each with its own timeout and error capture; an adapter throw never propagates out of the run.
- Site matching (decided): `sites` is free text. Normalize every entry to a lowercase hostname (strip scheme, path, `www.`); an entry matches an adapter only by exact normalized-hostname equality. Unmatched entries always go to the AI prompt. The AI call is skipped only when every entry matches an adapter whose outcome this run is `ok`; otherwise it runs for the remaining sites. Empty `sites` means the whole web: the adapter phase is skipped entirely and the AI call ALWAYS runs - the vacuous "every entry matches an ok adapter" (`[].every(...)`) must never skip it.
- `TIMEOUT_MS.search` currently bounds only the AI call. Adapters need their own budget (builder picks per-board bounds; the browser-lane adapters likely need minutes). The overall run bound must grow by the adapters' total, or adapters get a separate wall.

### Per-board access (research findings, verify at build)

- LinkedIn: logged-in lane; jobs search with `f_TPR=r86400` (24h) / `r604800` (1w) date filter. Relative timestamps need the parse table above.
- Greenhouse: probe-first. If the lane probe finds a Greenhouse session: `my.greenhouse.io/jobs/search?query=...` with Date posted Within 1/5/10/30 days, plus salary/work-type/employment-type filters that mirror the profile prefs. If not: stays on the AI prompt (anonymous access verified dead: 302 to sign-in, 406).
- RemoteOK: official JSON API. Element 0 of the array is `{last_updated, legal}` metadata, not a job - skip it. Jobs carry `epoch` and `date`; window client-side.
- Dice: public HTML search; listings are server-rendered `data-testid="job-card"` articles with relative hrefs (`/job-detail/<guid>`) - absolutize URLs. Exact posted-within parameter to verify at build.
- Built In: public HTML search; server-rendered `job-card-my-item` cards with `/job/<slug>/<id>` anchors; postedDate is a client-side Alpine filter dropdown - date handling to verify at build.
- WWR: category RSS feed (`/categories/remote-programming-jobs.rss`), newest-first; window client-side on pubDate. Content is stale as of 2026-12-07 (see premise probes): re-probe freshness and locate the live category feed before building; stale handling per failure handling below.
- simplify.jobs: browser-lane probe decides adapter vs AI prompt (probed 2026-12-10: DO NOT BUILD, stays on the AI prompt; scope table).
- Builder notes: URL-encode every `q=`; cap response body sizes (RemoteOK measured 832 KB).

### Failure handling (decided)

- Adapter outcome on a run: recorded on the run (new `adapter_results` text column on searchRuns, JSON `{windowStart, entries}`, one entry per adapter attempted: `{domain, outcome, observed, raw, found, durationMs, error}`; `durationMs` is queue-wait + request for lane adapters - queue-wait counts against the shared budget, so the entries must be able to account for the phase). `outcome` is an explicit enum - `ok | error | stale | window-overflow | lane-busy | no-session | budget-exhausted` - and the increment rule is stated once per outcome: `error` and `stale` increment `consecutive_failures`; every other outcome does not. Any outcome other than `ok` puts the board's domain back into the AI prompt's site list for the same run; the run continues and can still succeed.
- Entries are written as each adapter completes (the run row updated then), not only in the success transaction: a compound failure (adapter error, then the AI call fails or pauses) keeps the adapter diagnostics.
- Zero-success requires positive evidence (decided, 6b r1 MAJOR): `found: 0` counts as `ok` only when the adapter validated its results-page shape AND reports `observed` (items seen on the page, computed BEFORE any query or window filtering - a quiet niche query against a fresh board is a real zero, not `stale`). A zero-card page counts as a real zero only when the adapter has a board-specific positive validation signal for genuinely-empty results (e.g. Dice's no-results marker, LinkedIn's logged-in shell); a bare results container is not enough - it also validates a login wall or a layout change. An unexpected shape (parse-breakage, layout change, unvalidated zero-card page) is `error` - it increments and falls back to the AI prompt. Without this, a scrape-broken adapter scores zero-success, resets the counter, and gets its domain removed from the AI prompt: silent under-coverage, the design's own anti-goal.
- Stale / zero-hit guard (decided; membership fixed 6b r3): a feed-style adapter whose newest item predates `windowStart` is `stale` (`error: "stale feed: newest <date>, window <windowStart>"`), never a silent zero-success that resets the failure counter. "Feed-style" means latest-jobs sources only - WWR's RSS, RemoteOK's API - whose content is the feed itself; query-search pages (Dice, LinkedIn) are NEVER `stale`: a query page whose newest card is old is a real zero, already covered by the observed-evidence rule above (reading a query page as feed-style false-stales every quiet niche query and eventually raises a false "failing" chip). A server-side date filter satisfies freshness only through the observed-evidence rule above.
- Lane queue-wait accounting (decided): browser-lane adapters time the FIFO queue-wait separately from the request. A timeout while still queued is `lane-busy`: the board falls back to the AI prompt for that run, no increment, no warning chip - lane contention is not board breakage.
- Probe verdict cache (decided, 6b r1; trigger fixed 6b r2; persistence + scope fixed 6b r3): the Greenhouse/simplify lane probes run once per search (simplify has no probe in code: its verdict is DO NOT BUILD) and the verdict (positive OR negative) is cached, with the last-probe timestamp persisted in a `probed_at` column on `search_adapter_state` - an in-memory cache would let restarts defeat the weekly gate. "Re-probe on a later adapter error" is unreachable - with a cached negative the adapter never runs - so the re-probe trigger is instead: at most once every 7 days while the board is still in the search's sites, counted against the adapter-phase budget (one lane navigation per search per week; the rest of the runs pay nothing). The weekly re-probe applies to ANY cached verdict, not just negatives: a cached positive whose session has since died degrades to `no-session` on the next weekly probe (otherwise that board errors every run forever and its "not searched: no session" state is unreachable). Probe-negative is recorded as `no-session` (no increment): Boards line "not searched: no session (searched by AI instead)".
- Adapter-phase budget (decided, 6b r1; accounting fixed 6b r2; post-build fix-wave amendment, 2026-12-07): all adapters share one hard budget of 10 minutes total (HTTP adapters <= 30 s each; lane adapters each carry a fixed cap of `LANE_CAP_MS` = 240 s under the shared budget, no split and no floor; lane-cap fixed 2026-12-07). Queue-wait and probe time count AGAINST the shared budget. An adapter still queued when the budget expires is `lane-busy`; an adapter already in flight is ALLOWED TO FINISH - its overrun is bounded by its per-adapter cap and it records its natural outcome (a strict cut would leave the outcome outside the enum and force the builder to invent one; `error` would false-increment a healthy board); adapters that never ran are `budget-exhausted` (the outcome has a SECOND producer once the deadline can cut a fan-out: a query-page fan-out cut with zero in-window survivors records `budget-exhausted` from an adapter that DID run - undated cards pass windowing, so the signal fires only when every fetched card is parseably out-of-window; a cut that collected in-window hits returns an honest partial result carrying the cut error). None of the budget outcomes above increments the failure counter by itself - `lane-busy`, a never-ran `budget-exhausted`, and a cut-with-zero-in-window `budget-exhausted` are all neutral and put their sites back in the AI prompt - and an in-flight adapter follows the rule of its own natural outcome (`ok` resets the counter and keeps its site out of the prompt; `error`/`stale` increment and send it back). The cut-with-in-window-hits partial is the designed success: it records `ok` carrying the cut error on the entry for diagnosis only, resets the counter, and keeps its site OUT of the AI prompt, because the board genuinely searched. Worst-case run bound = `TIMEOUT_MS.search` (AI call) + 10 min + one capped in-flight overshoot; under the global one-running index this is a cross-search cost.
- Error text hygiene: entry `error` fields, `last_error`, and the `search-adapter-failed` log payload hold status text only - never response bodies or dumped error objects (a logged-in page body can contain the user's name and email).
- A broken adapter is never disabled; it is tried on every run. Consequence, accepted: a rotted LinkedIn adapter keeps its account-restriction exposure every run with only the warning chip as signal; the observed-evidence rule and raw counts keep zero-hit results diagnosable.
- New table `search_adapter_state (search_id, domain, consecutive_failures, last_error, probe_ok, probed_at, updated_at)` with `unique(search_id, domain)`; `ok` resets to 0, `error`/`stale` increment. `probe_ok` is the cached probe verdict (1 lane session confirmed, 0 negative, null never probed) and `probed_at` its timestamp - together they feed the weekly re-probe gate and survive restarts (plan-time resolution of the 6b r3 persistence fix). At >= 3 the search view exposes a warning - only for sites the search currently lists: a board removed from the sites never shows its stale failing chip (the tooltip claims an AI fallback that no longer happens; sites-filter clause fixed 2026-12-08). `remove()` is a soft delete (sets `deletedAt`; runs and hits are deliberately kept as the reader guard's marker - there is no hard-delete path): adapter-state rows are never hard-deleted and need no hiding: view() only ever sees live searches (list() and search() both filter deletedAt), so warnings never surface a soft-deleted search's rows (soft-delete hiding clause fixed 2026-12-07).
- The AI-pause machinery (AI_PAUSE kinds) is unaffected: adapter failures are not AI failures and never pause.

### Schema / view changes

- drizzle migration: `search_adapter_state` table (unique(search_id, domain)); `searchRuns.adapterResults`.
- `adapterResults` stores `{windowStart, entries}`; every outcome path (ok, error, stale, window-overflow, lane-busy, no-session, budget-exhausted) is an entry, so the Boards block never silently omits a selected board. `windowStart` persisted on the run makes a bad run diagnosable without guessing the schedule history (update() can change everyHours mid-history); it also goes into the `search-start` log.
- `SearchView` gains `adapters: { domain, warning: boolean }[]` (warning only when consecutive_failures >= 3); runs view exposes adapter entries.
- Observability: a `search-adapter-failed` log event for EVERY non-`ok` outcome (payload carries the outcome), beside the existing `search-start/done/failed`; observed/raw/found counts and per-adapter duration stored per entry, the run's windowStart once on the run.

### UI

Agreed prototype: ~/reports/job-hunt/2026-12/2026-12-06/2026-12-06-idea15-ui-prototype/v2.html (round 2, merged). Spec: ~/reports/job-hunt/2026-12/2026-12-06/2026-12-06-idea15-ui-prototype/ui-spec.md. Decisions log: decisions.md beside it.

- Search row: warning chip (amber Badge) on the last-run line when any board is at >= 3 consecutive failures ("dice.com failing").
- Run panel: "Boards" block between the summary line and the hits; one line per adapter attempted (full domain, found n / failed: reason, plus "searched by AI instead this run" on failure); AI-search line last. Pre-adapter runs get a one-line note on the newest such run only, keyed on a null `adapterResults` column - never on an empty entries array (an empty-`sites` whole-web run produces one). Running runs unchanged.
- Further states (6a MA-2, 6b r1): window-overflow boards get their own line `not searched: window past <board> filter max` (muted, with the "searched by AI instead this run" note); a probe-negative board reads `not searched: no session (searched by AI instead)`; a budget-exhausted board reads `not searched: adapter budget exhausted (searched by AI instead)`; when the AI call was skipped, the last line reads `AI search: not run (every selected site has an adapter)` instead of a found count.

## Premise probes (bounded curl from this machine; re-confirmed 2026-12-07 by the 6a review)

- RemoteOK `https://remoteok.com/api`: 200, JSON array of 100. Element 0 is `{last_updated, legal}` metadata, not a job; 99 jobs carry `epoch` + `date`. Response ~837 KB (re-measured 2026-12-07).
- WWR: `https://weworkremotely.com/rss` is 403 (Cloudflare). The per-category feed `https://weworkremotely.com/categories/remote-programming-jobs.rss` is 200 RSS 2.0, 25 items, newest-first - but CONTENT IS STALE: newest pubDate 2026-11-18, 18 days before the 2026-12-07 probe, zero items within 2 days, origin-served (`cf-cache-status: DYNAMIC`, no Age). A feed that averaged ~2 items/day until Nov 18 then stopped is frozen, not quiet. BLOCKER: builder must re-probe content freshness and locate the live category feed before building; stale handling per failure handling.
- Dice `https://www.dice.com/jobs?q=...&f=remote`: 200; 34 plain server-rendered `data-testid="job-card"` articles with titles; hrefs are relative (`/job-detail/<guid>`) - absolutize. No postedWithin parameter visible in HTML; verify at build.
- Built In `https://builtin.com/jobs?search=...`: 200; 25 server-rendered `job-card-my-item` cards with `/job/<slug>/<id>` anchors; postedDate is a client-side Alpine filter dropdown. Parseable from plain HTML.
- Greenhouse `https://my.greenhouse.io/jobs/search?query=engineer`, anonymous: 302 to sign-in, 406 on follow, empty body. The logged-in lane is LinkedIn-specific (`li_at` cookie check) and the schema holds no Greenhouse credential. Probe-first per the scope table.
- simplify.jobs: 200, server-rendered (ld+json + flight stream); category links at `/jobs?category=...`. Verdict still the builder's probe, per build order. Superseded 2026-12-10: the rendered-page re-probe found ld+json 0 and no job-bearing embedded state in the payloads it read (of 27 window globals only `__NEXT_DATA__` was read); verdict DO NOT BUILD (scope table).

## Peer scan (write order)

All writers of `searches`, `searchRuns`, `searchHits` are in `apps/api/src/search/search.service.ts` (grep over apps/ and libs/, specs excluded). The `search_runs_one_running` unique partial index is on `state` alone: ONE running run across ALL searches, not per-search (6a correction; stricter than first stated). Adapter work runs inside that lock, so worst-case run duration (sum of adapter budgets + the AI call) blocks every other search's tick(). Keep per-adapter budgets tight and state the worst-case bound in the plan. The new `search_adapter_state` rows are written by the same service inside the run transaction path. No second writer exists today; a future writer must take the same path.

## Left to the builder

- Per-board selectors and filter parameters (verify against the live sites at build; research notes are in section 15 of the brainstorm notes).
- simplify.jobs verdict and Greenhouse lane verdict (probe first, before building anything else). Recorded: simplify DO NOT BUILD (stays on the AI prompt), LinkedIn lane adapter CANNOT DETERMINE at the time, since built (2026-12-11); Greenhouse probe negative (sign-in wall, no lane credential), so it stays on the AI prompt.
- Exact filter-rounding table per board.
- Per-adapter timeout floors inside the decided 10-minute shared adapter-phase budget (queue-wait and probe time count against it; in-flight overshoot is capped per adapter).
- WWR live category feed (stale-feed blocker).
- Test strategy per repo conventions (vitest specs beside code; the injection requirement is decided above).

## Design review exit (Stage 6, closed 2026-12-07)

6a pillar sweep: CONDITIONAL GO; both blockers (WWR stale content, Greenhouse anonymous access) re-verified by independent probes and carried as builder re-probe obligations; all findings applied (36ee2579).

6b adversarial lens loop: 3 rounds (budget was 4 for >300 LOC). Round 3 verdict: shape QUIESCENT - no finding moved a component boundary, the `adapterResults` entry shape, the outcome enum, or any numbered invariant; the only shape-adjacent fix (`durationMs` semantics) resolved inside the existing entry shape with no new field. Mutation probes pinned the increment rule, the empty-sites guard, and the stale-guard membership (each red when mutated). Per-lens exits: Correctness - 4 MINOR from r3 applied, shape quiescent; Simplicity - OK, no findings in final round; Performance - OK, worst-case bound stated and structurally enforced; Observability - 1 MINOR applied; Security & privacy - passed r2 with no findings, dimension unedited, not re-run in r3. Round-3 findings applied in the commit after f53cea25. No NO-GO; no unresolved must-fix; Stage 7 unblocked.

## Sizing

Project-sized: one migration, one new module with up to seven adapters, prompt change, run/view plumbing, small UI. Build order: premise probes first (simplify.jobs, Greenhouse lane, WWR content freshness) -> window computation + prompt change (works with zero adapters) -> adapters in decided order -> failure state + warning.
