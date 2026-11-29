import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  copy, errorMessage, localDay, minSalaryOf, pass1, pass2, prompts, SearchCall, STICKY, urlKey,
  type Drop, type Preferences, type SearchesData, type SearchHitView, type SearchInput, type SearchReason, type SearchRunView, type SearchView,
} from '@jh/shared';
import { and, asc, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import { AI_PAUSE, classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { AiTimeout, runTask, TIMEOUT_MS } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { profile, searches, searchHits, searchRuns } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK, JobsService } from '../jobs/jobs.service';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { checkGone, privateUrls, type Fetcher } from './liveness';

/** The liveness GET; null (JOB_HUNT_READER=fake) skips liveness: every survivor passes. */
export const SEARCH_FETCH = Symbol('SEARCH_FETCH');
const HOUR = 3_600_000;
const TICK_MS = 60_000;
/** Dropped reasons Add anyway takes (classified positively: a reason not listed is never addable). */
const ADDABLE: SearchReason[] = ['seen', 'not_remote', 'pay', 'gone', 'same_role'];
type Trigger = SearchRunView['trigger'];
type SearchRow = typeof searches.$inferSelect;
type HitRow = typeof searchHits.$inferSelect;
/** What a run's fail needs to put a schedule back (I8). */
type Started = { runId: number; searchId: number; trigger: Trigger; prevNext: Date | null; setNext: Date | null };

const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
const canAdd = (h: HitRow) => h.addedAnywayJobId === null && (h.verdict === 'over_cap' || (h.verdict === 'dropped' && ADDABLE.includes(h.reason as SearchReason)));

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

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly pipeline: PipelineService,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    private readonly jobs: JobsService,
    @Inject(SEARCH_FETCH) private readonly fetch: Fetcher | null,
  ) {}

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

  runs(id: number): SearchRunView[] {
    this.search(id);
    return this.db.select().from(searchRuns).where(eq(searchRuns.searchId, id)).orderBy(desc(searchRuns.id)).all().map((r) => ({
      id: r.id, trigger: r.trigger, state: r.state, phase: r.phase as SearchRunView['phase'], error: r.error, note: r.note, costUsd: r.costUsd,
      found: r.found, added: r.added, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
      hits: this.db.select().from(searchHits).where(eq(searchHits.runId, r.id)).orderBy(asc(searchHits.id)).all().map(hitView),
    }));
  }

  /** The checks, the running row and the advanced schedule commit together (I1, I8); the AI call runs after this returns. */
  start(id: number, trigger: Trigger): { runId: number } {
    const started = this.db.transaction((): Started => {
      const s = this.search(id);
      if (this.runningRow()) throw new ConflictException(copy.search.already);
      const paused = this.pipeline.state().aiPaused;
      if (paused) throw new ConflictException(errorMessage(paused.kind, { message: paused.message }));
      const at = this.now();
      const { id: runId } = this.db.insert(searchRuns).values({ searchId: id, trigger, state: 'running', phase: 'searching', startedAt: new Date(at) }).returning({ id: searchRuns.id }).get();
      const setNext = this.after(at, s.everyHours);
      this.db.update(searches).set({ nextRunAt: setNext }).where(eq(searches.id, id)).run();
      return { runId, searchId: id, trigger, prevNext: s.nextRunAt, setNext };
    });
    this.log.log({ event: 'search-start', runId: started.runId, searchId: id, trigger });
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
      const prompt = prompts.search({
        queries, sites: lines(s.sites), titles: prefs.titles ?? '', locations: prefs.locations ?? [], workMode: prefs.workMode,
        today: localDay(new Date(this.now())),
      });
      // runTask aborts at the bound, but a model that ignores the abort would hold the run open: the race fails it anyway, and
      // also on shutdown, so the timer never outlives the app.
      let reject!: (e: unknown) => void;
      const bound = new Promise<never>((_, r) => (reject = r));
      const stop = () => reject(this.ac.signal.reason);
      const timer = setTimeout(() => reject(new AiTimeout(this.timeoutMs)), this.timeoutMs);
      if (this.ac.signal.aborted) stop();
      else this.ac.signal.addEventListener('abort', stop, { once: true });
      const { output, costUsd } = await Promise.race([runTask(this.models, 'search', prompt, SearchCall, this.ac.signal, this.timeoutMs), bound])
        .finally(() => (clearTimeout(timer), this.ac.signal.removeEventListener('abort', stop)));
      const hits = output.hits;

      // The call was paid: its cost and count are written now, so a failure after this keeps them.
      this.phase(st.runId, 'filtering', { costUsd, found: hits.length });
      const inApp = new Map<string, string>();
      const dry = this.jobs.create(hits.map((h) => h.url), true);
      for (const d of [...dry.duplicates, ...dry.archived]) {
        const k = urlKey(d.url);
        if ('key' in k) inApp.set(k.key, this.jobs.jobLabel(d.id));
      }
      // One sticky row per link at most: a later run drops it as seen, which is not sticky.
      const sticky = new Map(this.db.select({ k: searchHits.urlKey, reason: searchHits.reason, detail: searchHits.detail }).from(searchHits)
        .where(and(eq(searchHits.verdict, 'dropped'), inArray(searchHits.reason, STICKY))).all()
        .map((r) => [r.k, copy.search.reason(r.reason as SearchReason, r.detail)]));
      const min = minSalaryOf(prefs.minSalary);
      const drops: (Drop | null)[] = pass1(hits, { inApp, sticky, workMode: prefs.workMode, min });
      if (this.fetch) {
        const live = drops.flatMap((d, i) => (d ? [] : [hits[i].url]));
        // Host safety first, on its own bounds, so the HTTP budget running out never lets a private host through.
        const { priv, unchecked } = await privateUrls(live, { lookup: this.lookup, signal: this.ac.signal });
        const gone = await checkGone(live.filter((u) => !priv.has(u) && !unchecked.has(u)), { fetch: this.fetch, lookup: this.lookup, signal: this.ac.signal });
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
        // I2: only the first `cap` survivors reach create; I9: only through JobsService.create.
        const send = hits.filter((_, i) => !drops[i]).slice(0, s.cap).map((h) => h.url);
        const res = this.jobs.create(send, false);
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
        if (rows.length) this.db.insert(searchHits).values(rows).run();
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
        this.pipeline.pauseAi(kind, message);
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

  async addAnyway(hitId: number): Promise<{ jobId: number }> {
    const hit = () => {
      const h = this.db.select().from(searchHits).where(eq(searchHits.id, hitId)).get();
      const shown = h && this.db.select({ id: searches.id }).from(searchRuns).innerJoin(searches, eq(searches.id, searchRuns.searchId))
        .where(and(eq(searchRuns.id, h.runId), isNull(searches.deletedAt))).get();
      if (!h || !shown) throw new NotFoundException(copy.search.notFound('Link', hitId));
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
      const res = this.jobs.create([h.url], false);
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

  private runningRow() {
    return this.db.select().from(searchRuns).where(eq(searchRuns.state, 'running')).get();
  }

  private search(id: number): SearchRow {
    const s = this.db.select().from(searches).where(and(eq(searches.id, id), isNull(searches.deletedAt))).get();
    if (!s) throw new NotFoundException(copy.search.notFound('Search', id));
    return s;
  }

  private view(s: SearchRow): SearchView {
    const last = this.db.select().from(searchRuns).where(eq(searchRuns.searchId, s.id)).orderBy(desc(searchRuns.id)).get();
    return {
      id: s.id, name: s.name, queries: s.queries, sites: s.sites, everyHours: s.everyHours, cap: s.cap, nextRunAt: s.nextRunAt?.toISOString() ?? null,
      running: last?.state === 'running',
      last: last ? { at: last.startedAt.toISOString(), state: last.state, added: last.added } : null,
    };
  }
}

const hitView = (h: HitRow): SearchHitView => ({
  id: h.id, url: h.url, title: h.title, company: h.company, verdict: h.verdict, reason: h.reason as SearchReason | null,
  text: h.verdict === 'added' ? copy.search.added : h.verdict === 'over_cap' ? copy.search.overCap : copy.search.reason(h.reason as SearchReason, h.detail),
  jobId: h.jobId ?? h.addedAnywayJobId, canAdd: canAdd(h),
});
