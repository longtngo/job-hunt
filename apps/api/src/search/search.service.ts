import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  copy, effectiveQueries, errorMessage, isLinkedinUrl, localDay, minSalaryOf, pass1, pass2, prompts, SearchCall, STICKY, urlKey,
  type AdapterEntry, type AdapterResults, type Drop, type Preferences, type SearchesData, type SearchHit, type SearchHitView, type SearchInput, type SearchReason, type SearchRunsData, type SearchRunView, type SearchView,
} from '@jh/shared';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { AI_PAUSE, classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { AiTimeout, runTask, TIMEOUT_MS } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { jobs, profile, searches, searchHits, searchRuns } from '../db/schema';
import { DB } from '../db/tokens';
import { rootOf } from '../jobs/duplicates';
import { CLOCK, JobsService } from '../jobs/jobs.service';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { SqliteAdapterStateStore } from './adapters/adapter-state';
import { ADAPTER_ORDER, aiSitesAndSkip, normalizeSite } from './adapters/registry';
import { ADAPTER_BUDGET_MS, runAdapterPhase } from './adapters/runner';
import type { AdapterStateStore, LaneReader, SearchAdapter } from './adapters/types';
import { checkGone, privateUrls, type Fetcher } from './liveness';
import { computeWindow } from './window';

/** The liveness GET; null (JOB_HUNT_READER=fake) skips liveness: every survivor passes. */
export const SEARCH_FETCH = Symbol('SEARCH_FETCH');
/** The board adapters for this process; search.module registers the live ones, specs inject fakes via the constructor. */
export const ADAPTERS = Symbol('ADAPTERS');
/** What the adapters are built with: one fetcher, one lane browser (both null under fakeReader offline mode - search.module gates them together: feed adapters then record an offline error and never reach the network, lane adapters record error "no lane" and never drive a real browser), one clock. */
export const ADAPTER_DEPS = Symbol('ADAPTER_DEPS');
export interface AdapterDeps { fetch: typeof fetch | null; lane: LaneReader | null; now: () => number }
const HOUR = 3_600_000;
const TICK_MS = 60_000;
/** Dropped reasons Add anyway takes (classified positively: a reason not listed is never addable). `passed` is there too: a passed link
 * keeps its Add anyway, the way back once its message is gone (backlog 86). */
const ADDABLE: SearchReason[] = ['seen', 'not_remote', 'pay', 'gone', 'same_role', 'known_post', 'passed'];
type Trigger = SearchRunView['trigger'];
type SearchRow = typeof searches.$inferSelect;
type HitRow = typeof searchHits.$inferSelect;
/** What a run's fail needs to put a schedule back (I8), plus the run's window start (idea 15), computed once at start. */
type Started = { runId: number; searchId: number; trigger: Trigger; prevNext: Date | null; setNext: Date | null; windowStart: Date; epoch: number };

const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
/** The view's adapter-row order: ADAPTER_ORDER first; a domain the order does not name sorts last, store order among themselves (it still shows - the safe side). */
const orderOf = (domain: string) => { const i = ADAPTER_ORDER.indexOf(domain); return i === -1 ? ADAPTER_ORDER.length : i; };
const canAdd = (h: HitRow) => h.addedAnywayJobId === null && (h.verdict === 'over_cap' || (h.verdict === 'dropped' && ADDABLE.includes(h.reason as SearchReason)));
/** What a Pass takes (backlog 86): over the cap, and no job made from it. A row that is not this is never passed (the safe side). */
const canPass = (h: HitRow) => h.verdict === 'over_cap' && h.addedAnywayJobId === null;

@Injectable()
export class SearchService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('search');
  /** The search call's bound; a field so a spec can shorten it. */
  timeoutMs = TIMEOUT_MS.search;
  /** The liveness DNS lookup; a field so a spec can answer without the network (undefined: the real resolver). */
  lookup: ((host: string) => Promise<{ address: string }[]>) | undefined;
  private readonly ac = new AbortController();
  private bootAt = 0;
  private timer: NodeJS.Timeout | undefined;
  /** Adapter health per (search, domain): built here so the fixture clock drives its timestamps like every other write. */
  private readonly adapterState: AdapterStateStore;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly pipeline: PipelineService,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    private readonly jobs: JobsService,
    @Inject(SEARCH_FETCH) private readonly fetch: Fetcher | null,
    @Inject(ADAPTERS) private readonly adapters: SearchAdapter[],
    @Inject(ADAPTER_DEPS) private readonly adapterDeps: AdapterDeps,
  ) {
    this.adapterState = new SqliteAdapterStateStore(this.handle.db, () => new Date(this.now()));
  }

  private get db() {
    return this.handle.db;
  }

  onModuleInit(): void {
    // I6: a run the process died in is failed; its next_run_at was advanced at start, so nothing re-runs it.
    this.db.update(searchRuns).set({ state: 'failed', error: copy.search.restarted, phase: null, finishedAt: new Date(this.now()) }).where(eq(searchRuns.state, 'running')).run();
    this.bootAt = this.now();
  }

  onModuleDestroy(): void {
    this.stopTimer();
    this.ac.abort(new Error(copy.search.restarted));
  }

  startTimer(): void {
    this.stopTimer();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stopTimer(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Starts the oldest due search, unless a run runs or Claude is paused (it stays due). A slot missed while the app was closed is a catch-up. */
  tick(): void {
    try {
      if (this.pipeline.state().aiPaused || this.runningRow()) return;
      // A search that is off has no next_run_at (create, update and start keep everyHours null <=> nextRunAt null), so it is never due.
      const due = this.db.select().from(searches).where(and(lte(searches.nextRunAt, new Date(this.now())), isNull(searches.deletedAt)))
        .orderBy(asc(searches.nextRunAt), asc(searches.id)).get();
      if (due) this.start(due.id, due.nextRunAt!.getTime() < this.bootAt ? 'catch_up' : 'schedule');
    } catch (e) {
      this.log.error({ event: 'search-tick', error: e instanceof Error ? e.message : String(e) });
    }
  }

  list(): SearchesData {
    const paused = this.pipeline.state().aiPaused;
    return { searches: this.db.select().from(searches).where(isNull(searches.deletedAt)).orderBy(asc(searches.id)).all().map((s) => this.view(s)), ...(paused && { aiPaused: paused }) };
  }

  create(input: SearchInput): SearchView {
    const at = new Date(this.now());
    // I14: a new search is not due until a full period from now; Run now is the explicit spend.
    const row = this.db.insert(searches).values({ ...input, nextRunAt: this.after(this.now(), input.everyHours), createdAt: at, updatedAt: at }).returning().get();
    return this.view(row);
  }

  update(id: number, input: SearchInput): SearchView {
    const row = this.db.transaction(() => {
      const s = this.search(id);
      let nextRunAt = s.nextRunAt;
      if (input.everyHours !== s.everyHours) {
        const last = this.db.select().from(searchRuns).where(eq(searchRuns.searchId, id)).orderBy(desc(searchRuns.id)).get();
        // Turned on: a full period from now (I14); another frequency: from the last start; off: never due.
        nextRunAt = this.after(s.everyHours === null ? this.now() : (last?.startedAt.getTime() ?? this.now()), input.everyHours);
      }
      return this.db.update(searches).set({ ...input, nextRunAt, updatedAt: new Date(this.now()) }).where(eq(searches.id, id)).returning().get();
    });
    return this.view(row);
  }

  remove(id: number): void {
    this.db.transaction(() => {
      this.search(id);
      // I13
      if (this.db.select().from(searchRuns).where(and(eq(searchRuns.searchId, id), eq(searchRuns.state, 'running'))).get()) throw new ConflictException(copy.search.running);
      // Soft: its runs and hits stay, so a job it added is still read public-only (the hits are the reader guard's marker).
      this.db.update(searches).set({ deletedAt: new Date(this.now()), nextRunAt: null }).where(eq(searches.id, id)).run();
    });
  }

  runs(id: number, days?: number): SearchRunsData {
    const s = this.search(id);
    // The view re-derives each run's skip decision from what the run stored: the same aiSitesAndSkip rule, the same normalized site list.
    const sites = this.siteList(s);
    const domains = this.adapters.map((ad) => ad.domain);
    // days: a done run older than the cutoff is left out and counted; a running or failed run always shows, whatever its age.
    const mine = eq(searchRuns.searchId, id);
    const cutoff = days === undefined ? null : new Date(this.now() - days * 86_400_000);
    const rows = this.db.select().from(searchRuns)
      .where(cutoff ? and(mine, or(gte(searchRuns.startedAt, cutoff), inArray(searchRuns.state, ['running', 'failed']))) : mine).orderBy(desc(searchRuns.id)).all();
    const olderCount = cutoff ? this.db.select({ n: sql<number>`count(*)` }).from(searchRuns).where(and(mine, eq(searchRuns.state, 'done'), lt(searchRuns.startedAt, cutoff))).get()!.n : 0;
    // One grouped query feeds every card's counts; the rows themselves come from runHits(), one open card at a time. The planner does reach for search_hits_run_id here, but the win is the grouping, not the index.
    const counts = new Map(rows.map((r) => [r.id, { added: 0, dropped: 0, overCap: 0 }]));
    // The runs are named by a scoped subquery, one bind however many runs there are (a per-run IN list throws `too many SQL variables` past 32,766). No guard for the empty case: a search with no runs matches nothing, so no row comes back and the view stays [].
    for (const c of this.db.select({ runId: searchHits.runId, verdict: searchHits.verdict, n: sql<number>`count(*)` })
      .from(searchHits).where(inArray(searchHits.runId, this.db.select({ id: searchRuns.id }).from(searchRuns).where(eq(searchRuns.searchId, id))))
      .groupBy(searchHits.runId, searchHits.verdict).all()) {
      const into = counts.get(c.runId); // unreachable in-process (both reads are synchronous on the one connection); only another process committing between them could add a run here, and its hits are skipped (the safe side)
      if (!into) continue;
      // Classified positively: a verdict the column's type does not name counts nowhere (the safe side).
      if (c.verdict === 'added') into.added += c.n;
      else if (c.verdict === 'dropped') into.dropped += c.n;
      else if (c.verdict === 'over_cap') into.overCap += c.n;
    }
    const views = rows.map((r) => {
      // null: a run from before the feature (no column); []: this run recorded no adapter entries.
      const adapters = r.adapterResults === null ? null : (JSON.parse(r.adapterResults) as AdapterResults).entries ?? null;
      return {
        id: r.id, trigger: r.trigger, state: r.state, phase: r.phase as SearchRunView['phase'], error: r.error, note: r.note, costUsd: r.costUsd,
        found: r.found, added: r.added, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
        counts: counts.get(r.id)!,
        adapters, aiSkipped: adapters !== null && aiSitesAndSkip(sites, adapters, domains).skipAi,
      };
    });
    return { runs: views, olderCount };
  }

  /** One run's hit rows, in search order, for the hits endpoint: the search must be live (runs()' 404 path) and the run must belong to it. */
  runHits(id: number, runId: number): SearchHitView[] {
    this.search(id);
    const run = this.db.select({ id: searchRuns.id }).from(searchRuns).where(and(eq(searchRuns.id, runId), eq(searchRuns.searchId, id))).get();
    if (!run) throw new NotFoundException(copy.search.notFound('Run', runId));
    // An 'in_app' row names the job it is already in, so it can open it (backlog 86): one left join on the url key, and only 'in_app' rows take its id. An archived job counts; no match leaves the id null, as today.
    const rows = this.db.select({ hit: searchHits, jobId: jobs.id })
      .from(searchHits).leftJoin(jobs, eq(jobs.urlKey, searchHits.urlKey))
      .where(eq(searchHits.runId, runId)).orderBy(asc(searchHits.id)).all();
    return rows.map(({ hit, jobId }) => hitView(hit, hit.reason === 'in_app' && jobId !== null ? rootOf(this.handle, jobId) : null));
  }

  /** The checks, the running row and the advanced schedule commit together (I1, I8); the AI call runs after this returns. */
  start(id: number, trigger: Trigger): { runId: number } {
    const started = this.db.transaction((): Started => {
      const s = this.search(id);
      if (this.runningRow()) throw new ConflictException(copy.search.already);
      const paused = this.pipeline.state().aiPaused;
      if (paused) throw new ConflictException(errorMessage(paused.kind, { message: paused.message }));
      const at = this.now();
      // Idea 15: the window anchors on the last DONE run of this search, read before the new row exists (a failed run is never an anchor).
      const lastDone = this.db.select({ startedAt: searchRuns.startedAt }).from(searchRuns)
        .where(and(eq(searchRuns.searchId, id), eq(searchRuns.state, 'done'))).orderBy(desc(searchRuns.id)).get();
      const { windowStart } = computeWindow({ lastDoneStartedAt: lastDone?.startedAt ?? null, everyHours: s.everyHours, now: new Date(at) });
      // The run records its window from birth ({windowStart, entries: []}): a zero-adapter or empty-sites run is still diagnosable.
      const { id: runId } = this.db.insert(searchRuns).values({ searchId: id, trigger, state: 'running', phase: 'searching', startedAt: new Date(at), adapterResults: JSON.stringify({ windowStart: windowStart.toISOString(), entries: [] }) }).returning({ id: searchRuns.id }).get();
      const setNext = this.after(at, s.everyHours);
      this.db.update(searches).set({ nextRunAt: setNext }).where(eq(searches.id, id)).run();
      return { runId, searchId: id, trigger, prevNext: s.nextRunAt, setNext, windowStart, epoch: this.pipeline.authEpoch };
    });
    this.log.log({ event: 'search-start', runId: started.runId, searchId: id, trigger, windowStart: started.windowStart.toISOString() });
    void this.execute(started);
    return { runId: started.runId };
  }

  private async execute(st: Started): Promise<void> {
    try {
      const s = this.search(st.searchId);
      const prefs = JSON.parse(this.db.select({ prefsJson: profile.prefsJson }).from(profile).where(eq(profile.id, 1)).get()!.prefsJson) as Partial<Preferences>;
      // Nothing to build a query from: the prompt would be the work mode alone, and the web search would be paid for it.
      const queries = lines(s.queries);
      if (!queries.length && !prefs.titles?.trim() && !(prefs.locations ?? []).some((l) => l.trim())) throw new Error(copy.search.noQuery);
      // Idea 15: the board adapters run first, inside the try (their internal error capture keeps the run alive).
      const sites = this.siteList(s);
      let adapterHits: SearchHit[] = [];
      let aiSites = sites;
      let skipAi = false;
      if (sites.length) {
        const persisted: AdapterEntry[] = [];
        const { entries, hits } = await runAdapterPhase({
          searchId: st.searchId, windowStart: st.windowStart, sites,
          // m9: the adapters run against the SAME effective queries the prompt falls back to; no second fallback here.
          ctx: { queries: effectiveQueries(queries, prefs.titles ?? '', prefs.workMode, prefs.locations ?? []), ownQuery: queries[0], titles: prefs.titles ?? '', locations: prefs.locations ?? [], workMode: prefs.workMode, windowStart: st.windowStart, now: new Date(this.now()) },
          adapters: this.adapters, state: this.adapterState,
          // m18: two clocks enter here - the ctx `now` above (this.now(), the CLOCK token, wired to Date.now in
          // pipeline.module.ts) and adapterDeps.now() (Date.now, wired in search.module.ts). The specs inject the
          // same fake clock into both, so there is no divergence path today; if that ever changes, the ctx clock is
          // the window's anchor and the deps clock only bounds the adapter budget - a skew would shift entry
          // timestamps, not the window itself.
          deps: { ...this.adapterDeps, deadlineAt: this.adapterDeps.now() + ADAPTER_BUDGET_MS },
          onEntry: (e) => {
            persisted.push(e);
            this.db.update(searchRuns).set({ adapterResults: JSON.stringify({ windowStart: st.windowStart.toISOString(), entries: persisted }) }).where(eq(searchRuns.id, st.runId)).run();
          },
        });
        adapterHits = hits; // AdapterHit IS SearchHit's shape (same 8 fields): direct mapping, postedAt null passes through unfiltered.
        const sel = aiSitesAndSkip(sites, entries, this.adapters.map((ad) => ad.domain));
        aiSites = sel.sites;
        skipAi = sel.skipAi;
      }
      const prompt = prompts.search({
        queries, sites: aiSites, titles: prefs.titles ?? '', locations: prefs.locations ?? [], workMode: prefs.workMode,
        today: localDay(new Date(this.now())), windowStart: localDay(st.windowStart),
      });
      // runTask aborts at the bound, but a model that ignores the abort would hold the run open: the race fails it anyway, and
      // also on shutdown, so the timer never outlives the app.
      let aiHits: SearchHit[] = [];
      let costUsd: number | null = null;
      if (!skipAi) {
        let reject!: (e: unknown) => void;
        const bound = new Promise<never>((_, r) => (reject = r));
        const stop = () => reject(this.ac.signal.reason);
        const timer = setTimeout(() => reject(new AiTimeout(this.timeoutMs)), this.timeoutMs);
        if (this.ac.signal.aborted) stop();
        else this.ac.signal.addEventListener('abort', stop, { once: true });
        const r = await Promise.race([runTask(this.models, 'search', prompt, SearchCall, this.ac.signal, this.timeoutMs), bound])
          .finally(() => (clearTimeout(timer), this.ac.signal.removeEventListener('abort', stop)));
        aiHits = r.output.hits;
        costUsd = r.costUsd;
      }
      const hits = [...adapterHits, ...aiHits];

      // The call was paid: its cost and count are written now, so a failure after this keeps them.
      this.phase(st.runId, 'filtering', { costUsd, found: hits.length });
      const inApp = new Map<string, string>();
      // posts: false, so a known post stays in `new` and is dropped as one below
      const dry = this.jobs.create(hits.map((h) => h.url), true, { posts: false });
      for (const d of [...dry.duplicates, ...dry.archived]) {
        const k = urlKey(d.url);
        if ('key' in k) inApp.set(k.key, this.jobs.jobLabel(d.id));
      }
      // Only links not in the app can be another post of a job that is.
      const known = new Map<string, string>();
      for (const url of dry.new) {
        const k = urlKey(url);
        const label = this.jobs.knownPostLabel(url);
        if ('key' in k && label !== null) known.set(k.key, label);
      }
      // One sticky row per link at most: a later run drops it as seen, which is not sticky.
      const sticky = new Map(this.db.select({ k: searchHits.urlKey, reason: searchHits.reason, detail: searchHits.detail }).from(searchHits)
        .where(and(eq(searchHits.verdict, 'dropped'), inArray(searchHits.reason, STICKY))).all()
        .map((r) => [r.k, copy.search.reason(r.reason as SearchReason, r.detail)]));
      const min = minSalaryOf(prefs.minSalary);
      const drops: (Drop | null)[] = pass1(hits, { inApp, known, sticky, workMode: prefs.workMode, min });
      if (this.fetch) {
        const live = drops.flatMap((d, i) => (d ? [] : [hits[i].url]));
        // Host safety first, on its own bounds, so the HTTP budget running out never lets a private host through.
        const { priv, unchecked } = await privateUrls(live, { lookup: this.lookup, signal: this.ac.signal });
        // LinkedIn is never fetched anonymously: a 429/999 reads as alive, and it risks the logged-in account.
        const gone = await checkGone(live.filter((u) => !priv.has(u) && !unchecked.has(u) && !isLinkedinUrl(u)), { fetch: this.fetch, lookup: this.lookup, signal: this.ac.signal });
        hits.forEach((h, i) => {
          if (drops[i]) return;
          const g = gone.get(h.url);
          if (priv.has(h.url)) drops[i] = { reason: 'not_a_post', detail: copy.search.privateAddress };
          else if (unchecked.has(h.url)) drops[i] = { reason: 'not_a_post', detail: copy.search.hostUnchecked };
          else if (g && 'unsafe' in g) drops[i] = { reason: 'not_a_post', detail: copy.search.privateRedirect };
          else if (g && 'unchecked' in g) drops[i] = { reason: 'not_a_post', detail: copy.search.redirectUnchecked };
          else if (g && 'gone' in g) drops[i] = { reason: 'gone', detail: g.gone };
        });
      }
      // Shut down during the checks: their survivors are unchecked, so nothing is handed off (the run fails as stopped).
      this.ac.signal.throwIfAborted();
      const sameRole = pass2(hits, drops.map((d) => !d || d.reason === 'in_app'), drops.map((d) => !d), this.jobs.roleIndex());
      sameRole.forEach((d, i) => (drops[i] ??= d));

      const note = prefs.minSalary?.trim() && min === null ? copy.search.payOff : null;
      const added = this.db.transaction(() => {
        if (!this.db.select().from(searchRuns).where(and(eq(searchRuns.id, st.runId), eq(searchRuns.state, 'running'))).get()) return null;
        // The sticky links were read before this run's work, so a Pass made while it ran is not in that map (backlog 86): read the
        // passed links again and drop those as seen, with the same words, BEFORE the cap is counted - a passed link never takes a place.
        const passed = new Set(this.db.select({ k: searchHits.urlKey }).from(searchHits)
          .where(and(eq(searchHits.verdict, 'dropped'), eq(searchHits.reason, 'passed'))).all().map((r) => r.k));
        if (passed.size) {
          const words = copy.search.reason('passed', null);
          hits.forEach((h, i) => { const k = urlKey(h.url); if (!drops[i] && 'key' in k && passed.has(k.key)) drops[i] = { reason: 'seen', detail: words }; });
        }
        // I2: only the first `cap` survivors reach create; I9: only through JobsService.create.
        const send = hits.filter((_, i) => !drops[i]).slice(0, s.cap).map((h) => h.url);
        const res = this.jobs.create(send, false, { posts: false });
        const made = new Map(res.created.flatMap((c) => { const k = urlKey(c.url); return 'key' in k ? [[k.key, c.id] as const] : []; }));
        const raced = new Map([...res.duplicates, ...res.archived].flatMap((c) => { const k = urlKey(c.url); return 'key' in k ? [[k.key, c.id] as const] : []; }));
        // I3: one row per hit, in search order.
        const rows = hits.map((h, i) => {
          const k = urlKey(h.url);
          const key = 'key' in k ? k.key : '';
          const base = { runId: st.runId, url: h.url, urlKey: key, title: h.title, company: h.company, location: h.location, workMode: h.workMode, salary: h.salary, snippet: h.snippet };
          const d = drops[i];
          if (d) return { ...base, verdict: 'dropped' as const, reason: d.reason, detail: d.detail };
          if (made.has(key)) return { ...base, verdict: 'added' as const, jobId: made.get(key)! };
          // A link that became a job between the dry run and this create (a race).
          if (raced.has(key)) return { ...base, verdict: 'dropped' as const, reason: 'in_app', detail: this.jobs.jobLabel(raced.get(key)!) };
          return { ...base, verdict: 'over_cap' as const };
        });
        // Chunked at 500 rows per statement (500 x 12 keys = 6000 params): the fan-out makes `rows` unbounded,
        // and one statement past SQLite's 32766-parameter cap fails the run on every retry. The transaction wraps every batch.
        for (let i = 0; i < rows.length; i += 500) this.db.insert(searchHits).values(rows.slice(i, i + 500)).run();
        const n = res.created.length;
        this.db.update(searchRuns).set({ state: 'done', phase: null, found: hits.length, added: n, costUsd, note, finishedAt: new Date(this.now()) })
          .where(and(eq(searchRuns.id, st.runId), eq(searchRuns.state, 'running'))).run();
        return n;
      });
      this.log.log({ event: 'search-done', runId: st.runId, found: hits.length, added, costUsd });
    } catch (e) {
      this.fail(st, e);
    }
  }

  private fail(st: Started, err: unknown): void {
    try {
      let kind;
      try {
        kind = classify(err);
      } catch {
        kind = 'unknown' as const;
      }
      const message = err instanceof Error ? err.message : String(err);
      const error = errorMessage(kind, err instanceof AiTimeout ? { message, minutes: err.ms / 60_000 } : { message });
      this.db.update(searchRuns).set({ state: 'failed', error, phase: null, finishedAt: new Date(this.now()) }).where(and(eq(searchRuns.id, st.runId), eq(searchRuns.state, 'running'))).run();
      if (AI_PAUSE.includes(kind)) {
        this.pipeline.pauseAi(kind, message, st.epoch);
        // I8: a scheduled run lost to a pause stays due, unless the user changed the schedule since it started (turning it off nulls
        // next_run_at, so the value start set still being there also means it still has a frequency).
        if (st.trigger !== 'manual' && st.setNext) {
          this.db.update(searches).set({ nextRunAt: st.prevNext }).where(and(eq(searches.id, st.searchId), eq(searches.nextRunAt, st.setNext))).run();
        }
      }
      this.log.warn({ event: 'search-failed', runId: st.runId, kind, error: err instanceof Error ? (err.stack ?? message) : message });
    } catch (e) {
      this.log.error({ event: 'search-fail-write', runId: st.runId, error: e instanceof Error ? e.message : String(e) });
    }
  }

  /** "I do not want this one" (backlog 86): an over-the-cap link leaves its group, and no later search brings it back. The check and the
   * write are one transaction, so a Pass cannot land on a row another write has changed. */
  pass(hitId: number): void {
    this.db.transaction(() => {
      const h = this.link(hitId);
      if (!canPass(h)) throw new BadRequestException(copy.search.cantPass);
      this.db.update(searchHits).set({ verdict: 'dropped', reason: 'passed', detail: null }).where(eq(searchHits.id, hitId)).run();
    });
  }

  /** The way back, while the message's Undo still stands: over the cap and no reason again. Only a passed row with no job from it. */
  unpass(hitId: number): void {
    this.db.transaction(() => {
      const h = this.link(hitId);
      if (h.verdict !== 'dropped' || h.reason !== 'passed' || h.addedAnywayJobId !== null) throw new BadRequestException(copy.search.cantPass);
      this.db.update(searchHits).set({ verdict: 'over_cap', reason: null, detail: null }).where(eq(searchHits.id, hitId)).run();
    });
  }

  /** A hit row, and the search it belongs to: 404 when the row is not there, or its search is deleted (a deleted search keeps its rows). */
  private link(hitId: number): HitRow {
    const h = this.db.select().from(searchHits).where(eq(searchHits.id, hitId)).get();
    const shown = h && this.db.select({ id: searches.id }).from(searchRuns).innerJoin(searches, eq(searches.id, searchRuns.searchId))
      .where(and(eq(searchRuns.id, h.runId), isNull(searches.deletedAt))).get();
    if (!h || !shown) throw new NotFoundException(copy.search.notFound('Link', hitId));
    return h;
  }

  async addAnyway(hitId: number): Promise<{ jobId: number }> {
    // Read again inside the transaction: the host check takes a while, and the row may have changed under it.
    const hit = () => {
      const h = this.link(hitId);
      if (!canAdd(h)) throw new BadRequestException(copy.search.cantAdd);
      return h;
    };
    // pay, not_remote and seen drop before the run's host check, so a web link gets it here before it can reach the reader (I10).
    if (this.fetch) {
      const { priv } = await privateUrls([hit().url], { lookup: this.lookup, signal: this.ac.signal });
      this.ac.signal.throwIfAborted(); // shut down mid-check: the link is unchecked (one url always starts otherwise)
      if (priv.size) throw new BadRequestException(copy.search.cantAddPrivate);
    }
    return this.db.transaction(() => {
      const h = hit();
      const res = this.jobs.create([h.url], false, { posts: false }); // "anyway": a known post becomes its own job
      const made = res.created[0];
      if (made) {
        this.db.update(searchHits).set({ addedAnywayJobId: made.id }).where(eq(searchHits.id, hitId)).run();
        return { jobId: made.id };
      }
      const existing = res.duplicates[0] ?? res.archived[0];
      if (existing) {
        this.db.update(searchHits).set({ addedAnywayJobId: existing.id }).where(eq(searchHits.id, hitId)).run();
        return { jobId: existing.id };
      }
      throw new BadRequestException(copy.search.cantAdd);
    });
  }

  private after(from: number, everyHours: number | null): Date | null {
    return everyHours === null ? null : new Date(from + everyHours * HOUR);
  }

  // ponytail: no 'adding' phase is written: the hand-off is one synchronous transaction, so nothing could ever read it. Upgrade path: write
  // it once the hand-off awaits anything.
  private phase(runId: number, phase: 'filtering', paid: { costUsd: number | null | undefined; found: number }): void {
    this.db.update(searchRuns).set({ phase, ...paid }).where(and(eq(searchRuns.id, runId), eq(searchRuns.state, 'running'))).run();
  }

  /** A search run is in progress (the desktop shell keeps the machine awake while one is). */
  isRunning(): boolean {
    return this.runningRow() !== undefined;
  }

  private runningRow() {
    return this.db.select().from(searchRuns).where(eq(searchRuns.state, 'running')).get();
  }

  private search(id: number): SearchRow {
    const s = this.db.select().from(searches).where(and(eq(searches.id, id), isNull(searches.deletedAt))).get();
    if (!s) throw new NotFoundException(copy.search.notFound('Search', id));
    return s;
  }

  /** The search's site list, normalized once: the run derives its prompt sites and skip decision from this, and `runs()` re-derives the view's aiSkipped from the same list - one derivation, no drift. */
  private siteList(s: SearchRow): string[] {
    return lines(s.sites).map(normalizeSite).filter(Boolean);
  }

  private view(s: SearchRow): SearchView {
    const last = this.db.select().from(searchRuns).where(eq(searchRuns.searchId, s.id)).orderBy(desc(searchRuns.id)).get();
    const sites = this.siteList(s);
    return {
      id: s.id, name: s.name, queries: s.queries, sites: s.sites, everyHours: s.everyHours, cap: s.cap, nextRunAt: s.nextRunAt?.toISOString() ?? null,
      running: last?.state === 'running',
      last: last ? { at: last.startedAt.toISOString(), state: last.state, added: last.added } : null,
      // I13's soft delete needs no join here: view() only ever sees live searches (list() and search() both filter deletedAt).
      // Filtered to the current sites: the chip's tooltip claims an AI fallback, and a board no longer searched is never fallen back to.
      adapters: this.adapterState.warnings(s.id).filter((a) => sites.includes(a.domain)).sort((a, b) => orderOf(a.domain) - orderOf(b.domain)),
    };
  }
}

const hitView = (h: HitRow, inAppJobId: number | null): SearchHitView => ({
  id: h.id, url: h.url, title: h.title, company: h.company, verdict: h.verdict, reason: h.reason as SearchReason | null,
  text: h.verdict === 'added' ? copy.search.added : h.verdict === 'over_cap' ? copy.search.overCap : copy.search.reason(h.reason as SearchReason, h.detail),
  jobId: h.jobId ?? h.addedAnywayJobId ?? inAppJobId, canAdd: canAdd(h), canPass: canPass(h),
});
