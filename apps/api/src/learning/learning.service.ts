import { ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import {
  agreement, byJob, copy, DELETED_MAX, differ, Distilled, errorMessage, isSignal, LEARN_EVERY, LEARN_MIN, LEARN_TIMEOUT_MS, lessons, lessonStats, newLessons, PREF_ID, PREFS_MAX,
  foldNotes, LESSONS_MAX, PREF_TEXT_MAX, prompts, round1, sameScores, SIGNAL_WEIGHT, BREAKDOWN_KEYS,
  type BreakdownKey, type DistillLesson, type LearningData, type Lesson, type ParseOutput, type Preferences, type RatingRow, type ScoreKey, type ScoreOutput,
} from '@jh/shared';
import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { AI_PAUSE, classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { AiTimeout, runTask } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { jobs, learnedPrefs, learnRuns, profile, runs } from '../db/schema';
import { DB } from '../db/tokens';
import { cardCompany, CLOCK, JobsService } from '../jobs/jobs.service';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { activePrefs, gapCells, learnedOf, newestDoneRun, newestRun, overallCounts, readOutput, ratingRows, storedPairs, useLearned, type LearnRunRow } from './state';

/** Per sent job: the user's rating minus the pre-adjustment AI value, per key, and whether its overall may count (I16). */
/** `sent`: the lesson went to the model (only those can be cited); every rated job is here, for what the lessons show as a whole. */
type Evidence = Map<number, { gap: Partial<Record<ScoreKey, number>>; overallOnly: boolean; sent: boolean }>;
const MAX_ITEMS = 6;
/** The call's own timer fails a live run at `timeoutMs`; a row still running past it plus this margin is one whose failed-state write was
 * lost, and nothing will finish it. A late timer takes milliseconds; the write's tries take at most about 18 s (3 x 5 s busy wait + 2 x 1 s). */
export const STALE_MARGIN_MS = 60_000;
export const FAIL_WRITE_TRIES = 3;
const chars = (s: string) => Array.from(s).length;

@Injectable()
export class LearningService implements OnModuleInit {
  private readonly log = new Logger('learning');
  /** The learn call's bound; a field so a spec can shorten it. */
  timeoutMs = LEARN_TIMEOUT_MS;
  /** The pause between tries of the failed-state write. Each try already waits out a locked database for better-sqlite3's 5 s busy
   * timeout; this covers a lock that outlasts that, briefly. A field so a spec can shorten it. */
  failRetryMs = 1000;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly pipeline: PipelineService,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    // I14: a run the process died in never finishes; its call is gone with the process.
    this.db.update(learnRuns).set({ state: 'failed', error: copy.learning.restarted, finishedAt: new Date(this.now()) }).where(eq(learnRuns.state, 'running')).run();
    this.jobs.onLessons(() => this.maybeLearn());
  }

  private get db() {
    return this.handle.db;
  }

  /** Auto learning (I13): run by the lessons hook after the write committed; the hook logs what it throws. */
  maybeLearn(): void {
    if (this.pipeline.state().aiPaused) return;
    const last = newestRun(this.handle); // a running one: learn() joins it
    const rows = ratingRows(this.handle);
    if (lessonStats(rows).rated.length < LEARN_MIN) return;
    // The cursor is the newest run in any state: a failing distill is not re-fired on every write (Try again is manual).
    if (newLessons(rows, last?.maxEventId ?? 0) >= LEARN_EVERY) this.learn({ fresh: false, trigger: 'auto' });
  }

  /** Starts a run: the checks and the running row commit synchronously (I2), the one AI call (I4) runs after this returns. A normal
   * request while a run is running returns that run; so does a fresh one while a fresh one runs. */
  learn({ fresh, trigger }: { fresh: boolean; trigger: 'auto' | 'manual' }): { runId: number } {
    const started = this.db.transaction(() => {
      const rows = ratingRows(this.handle);
      const { rated, weight } = lessonStats(rows);
      if (rated.length < LEARN_MIN) throw new ConflictException(copy.learning.tooFew(rated.length));
      const paused = this.pipeline.state().aiPaused;
      if (paused) throw new ConflictException(errorMessage(paused.kind, { message: paused.message }));
      this.db.update(learnRuns).set({ state: 'failed', error: this.timedOut(), finishedAt: new Date(this.now()) })
        .where(and(eq(learnRuns.state, 'running'), lt(learnRuns.startedAt, this.staleBefore()))).run();
      const running = this.db.select().from(learnRuns).where(eq(learnRuns.state, 'running')).get();
      if (running) {
        if (fresh && !running.fresh) throw new ConflictException(copy.learning.already);
        return { runId: running.id, start: null };
      }
      const active = activePrefs(this.handle);
      const learned = active.filter((p) => p.origin === 'learned');
      const { sent, evidence } = this.distill(rows, rated);
      const p = this.db.select({ prefsJson: profile.prefsJson }).from(profile).where(eq(profile.id, 1)).get()!; // row 1 always exists (db.ts)
      const deleted = this.db.select().from(learnedPrefs).where(eq(learnedPrefs.state, 'deleted'))
        .orderBy(desc(sql`coalesce(${learnedPrefs.deletedAt}, ${learnedPrefs.updatedAt})`), desc(learnedPrefs.id)).limit(DELETED_MAX).all();
      const prompt = prompts.learn({
        lessons: sent,
        own: active.filter((x) => x.origin === 'user').map((x) => x.text),
        current: fresh ? [] : learned.map(({ id, text }) => ({ id, text })),
        deleted: deleted.map((d) => ({ text: d.text, at: (d.deletedAt ?? d.updatedAt).toISOString().slice(0, 10) })),
        preferences: JSON.parse(p.prefsJson) as Preferences,
      });
      const { id } = this.db.insert(learnRuns).values({
        state: 'running', fresh, trigger, rated: rated.length, weight, maxEventId: rows.at(-1)?.id ?? 0,
        jobIds: sent.map((l) => l.job), sentIds: learned.map((x) => ({ id: x.id, rev: x.rev })), startedAt: new Date(this.now()),
      }).returning({ id: learnRuns.id }).get();
      return { runId: id, start: { prompt, evidence } };
    });
    if (started.start) {
      this.log.log({ event: 'learn-start', runId: started.runId, trigger, fresh });
      void this.call(started.runId, started.start.prompt, started.start.evidence);
    }
    return { runId: started.runId };
  }

  /** A learning run is in progress (a row left running past the stale bound does not count). */
  isRunning(): boolean {
    const r = this.db.select().from(learnRuns).where(eq(learnRuns.state, 'running')).get();
    return !!r && r.startedAt >= this.staleBefore();
  }

  private staleBefore(): Date {
    return new Date(this.now() - this.timeoutMs - STALE_MARGIN_MS);
  }

  private timedOut(): string {
    return errorMessage('ai_timeout', { minutes: this.timeoutMs / 60_000 });
  }

  private async call(runId: number, prompt: string, evidence: Evidence): Promise<void> {
    const epoch = this.pipeline.authEpoch;
    try {
      // ponytail: nothing aborts a learn call on shutdown; a process that dies mid-call leaves it to the boot rule (I14).
      // runTask aborts at the bound, but a model that ignores the abort would hold the run open: the race fails it anyway.
      let timer: NodeJS.Timeout | undefined;
      const bound = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new AiTimeout(this.timeoutMs)), this.timeoutMs)));
      const { output, model } = await Promise.race([runTask(this.models, 'learn', prompt, Distilled, new AbortController().signal, this.timeoutMs), bound])
        .finally(() => clearTimeout(timer));
      this.finish(runId, output, model, evidence);
    } catch (e) {
      await this.fail(runId, e, epoch);
    }
  }

  private async fail(runId: number, err: unknown, epoch: number): Promise<void> {
    try {
      let kind;
      try {
        kind = classify(err);
      } catch {
        kind = 'unknown' as const;
      }
      const message = err instanceof Error ? err.message : String(err);
      const error = errorMessage(kind, err instanceof AiTimeout ? { message, minutes: err.ms / 60_000 } : { message });
      // Tried FAIL_WRITE_TRIES times: a row left running blocks Learn now until the stale bound, about 11 minutes.
      for (let attempt = 1; ; attempt++) {
        try {
          this.db.update(learnRuns).set({ state: 'failed', error, finishedAt: new Date(this.now()) }).where(and(eq(learnRuns.id, runId), eq(learnRuns.state, 'running'))).run();
          break;
        } catch (e) {
          if (attempt >= FAIL_WRITE_TRIES) throw e;
          this.log.warn({ event: 'learn-fail-write-retry', runId, attempt, error: e instanceof Error ? e.message : String(e) });
          await new Promise((r) => setTimeout(r, this.failRetryMs));
        }
      }
      if (AI_PAUSE.includes(kind)) this.pipeline.pauseAi(kind, message, epoch);
      this.log.warn({ event: 'learn-failed', runId, kind, error: err instanceof Error ? (err.stack ?? message) : message });
    } catch (e) {
      this.log.error({ event: 'learn-fail-write', runId, error: e instanceof Error ? e.message : String(e) });
    }
  }

  /** The swap, in one transaction (I7, I17): the sent learned rows still active at their start rev are replaced; an item restating a sent
   * row the user changed during the call is dropped; an item needs 2 counted jobs (I16); the trim to the cap removes only new rows. */
  private finish(runId: number, output: Distilled, model: string, evidence: Evidence): void {
    const at = new Date(this.now());
    this.db.transaction(() => {
      const run = this.db.select().from(learnRuns).where(and(eq(learnRuns.id, runId), eq(learnRuns.state, 'running'))).get();
      if (!run) return;
      const sentRev = new Map(run.sentIds.map((s) => [s.id, s.rev]));
      const active = activePrefs(this.handle);
      const replaced = active.filter((p) => p.origin === 'learned' && sentRev.get(p.id) === p.rev).map((p) => p.id);
      const items = output.preferences.flatMap((p) => {
        const m = PREF_ID.exec(p.from ?? '');
        const from = m && sentRev.has(Number(m[1])) ? Number(m[1]) : null;
        if (from !== null && !replaced.includes(from)) return [];
        const text = p.text.trim();
        if (chars(text) < 1 || chars(text) > PREF_TEXT_MAX) return [];
        const support = [...new Set(p.jobs)].filter((j) => evidence.get(j)?.sent && counts(evidence, j, p.criterion, p.direction)).length;
        return support >= 2 ? [{ text, criterion: p.criterion, direction: p.direction, support, from }] : [];
      }).slice(0, MAX_ITEMS);
      // Stable across runs (m7): a current preference the model did not restate, and did not rewrite under another id, stays while the lessons still
      // show it (2 or more jobs in its direction). One the model restated is replaced by its new text; a fresh run starts from nothing.
      const shows = (p: typeof learnedPrefs.$inferSelect) => [...evidence.keys()].filter((j) => counts(evidence, j, p.criterion as BreakdownKey, p.direction as 'higher' | 'lower')).length;
      const kept = run.fresh ? [] : active.filter((p) => replaced.includes(p.id) && p.criterion !== null && p.direction !== null
        && !items.some((i) => i.from === p.id || i.criterion === p.criterion) // a new item on the criterion, either way, replaces it: both would contradict
        && shows(p) >= 2);
      for (const p of kept) {
        replaced.splice(replaced.indexOf(p.id), 1);
        // The number the Profile shows is what the lessons show now, not what it was when the preference was written.
        if (shows(p) !== p.support) this.db.update(learnedPrefs).set({ support: shows(p) }).where(eq(learnedPrefs.id, p.id)).run();
      }
      const room = Math.max(0, PREFS_MAX - (active.length - replaced.length));
      // Restated ones first, then best supported (stable on ties), inserted in the model's order.
      // An item restating a current preference goes first: trimming it would leave the lessons with nothing where it stood.
      const restates = (i: (typeof items)[number]) => i.from !== null || active.some((p) => i.criterion === p.criterion && replaced.includes(p.id));
      const keep = new Set([...items].sort((a, b) => Number(restates(b)) - Number(restates(a)) || b.support - a.support).slice(0, room));
      if (replaced.length) this.db.update(learnedPrefs).set({ state: 'replaced', updatedAt: at }).where(inArray(learnedPrefs.id, replaced)).run();
      const made = items.filter((i) => keep.has(i));
      if (made.length) {
        this.db.insert(learnedPrefs).values(made.map((i) => ({ text: i.text, criterion: i.criterion, direction: i.direction, support: i.support, origin: 'learned', state: 'active', learnRunId: runId, createdAt: at, updatedAt: at }))).run();
      }
      this.db.update(learnRuns).set({ state: 'done', model, finishedAt: at }).where(eq(learnRuns.id, runId)).run();
    });
  }

  /** The lessons the prompt sends (rated jobs only: a signal-only lesson never reaches it), changed since the newest done run first,
   * then the heaviest, newest on ties, up to 60; and each one's evidence. */
  private distill(rows: RatingRow[], rated: Lesson[]): { sent: DistillLesson[]; evidence: Evidence } {
    const cursor = newestDoneRun(this.handle)?.maxEventId ?? 0;
    const before = lessons(rows.filter((r) => r.id <= cursor));
    const newest = new Map(rows.map((r) => [r.jobId, r.id])); // rows are in id order: the last one wins
    const changed = (l: Lesson) =>
      !sameScores(before.get(l.jobId)?.ratings ?? {}, l.ratings) || rows.some((r) => r.jobId === l.jobId && r.id > cursor && isSignal(r.kind));
    const order = rated.map((l) => ({ l, changed: changed(l) }))
      .sort((a, b) => Number(b.changed) - Number(a.changed) || b.l.weight - a.l.weight || newest.get(b.l.jobId)! - newest.get(a.l.jobId)!)
      .slice(0, LESSONS_MAX)
      .map((x) => x.l);
    const { cells, scoreOf, netsOf } = gapCells(this.handle, rows);
    const evidence: Evidence = new Map();
    const sentIds = new Set(order.map((l) => l.jobId));
    const cellsByJob = new Map<number, typeof cells>();
    for (const c of cells) cellsByJob.set(c.p.jobId, [...(cellsByJob.get(c.p.jobId) ?? []), c]);
    // One fold per job, over that job's own rows: folded over every row at once, two jobs' notes on the same criterion
    // collapse to the newest one and every lesson line would show the wrong candidate's words.
    const notesByJob = byJob(rows);
    const gapsOf = (l: Lesson) => {
      const mine = cellsByJob.get(l.jobId) ?? [];
      const gap: Partial<Record<ScoreKey, number>> = {};
      for (const c of mine) gap[c.p.key] = c.gap;
      // The overall counts only for a job rated on nothing else whose score run moved nothing and hit no dealbreaker: else the
      // pre-adjustment overall is a derived number (design P1).
      const overall = mine.find((c) => c.p.key === 'overall');
      const o = overall ? scoreOf(overall.p.scoreRunId) : null;
      return { mine, gap, overallOnly: Object.keys(l.ratings).every((k) => k === 'overall') && overallCounts(o, netsOf) };
    };
    for (const l of rated) { const { gap, overallOnly } = gapsOf(l); evidence.set(l.jobId, { gap, overallOnly, sent: sentIds.has(l.jobId) }); }
    const sent = order.map((l): DistillLesson => {
      const { mine } = gapsOf(l);
      const own = mine.map((c) => c.p);
      const aiPre: Partial<Record<ScoreKey, number>> = {};
      for (const c of mine) aiPre[c.p.key] = round1(c.before);
      // ponytail: the adjustments shown are those of the newest paired row's score run; cells set against older runs may differ.
      const newestPair = own.reduce<(typeof own)[number] | undefined>((a, p) => (!a || p.rowId > a.rowId ? p : a), undefined);
      const shown = netsOf(scoreOf(newestPair?.scoreRunId ?? null));
      const parse = readOutput(this.db.select().from(runs).where(and(eq(runs.jobId, l.jobId), eq(runs.kind, 'read'), eq(runs.state, 'done'))).orderBy(desc(runs.id)).get());
      return {
        job: l.jobId,
        title: parse?.positionTitle ?? '',
        workMode: parse?.workMode ?? null,
        salary: parse?.salary ?? null,
        technologies: parse?.technologies ?? [],
        ai: aiPre,
        adjustments: BREAKDOWN_KEYS.filter((k) => (shown[k] ?? 0) !== 0).map((k) => ({ criterion: k, delta: shown[k]! })),
        you: l.ratings,
        notes: foldNotes(notesByJob.get(l.jobId) ?? []),
        signals: Object.fromEntries(Object.entries(l.signals).filter(([, c]) => c > 0)),
        weight: l.weight,
      };
    });
    return { sent, evidence };
  }

  data(): LearningData {
    const rows = ratingRows(this.handle);
    const { all, rated, weight } = lessonStats(rows);
    const ps = storedPairs(this.handle, rows);
    const last = newestRun(this.handle);
    const sum = (k: keyof typeof SIGNAL_WEIGHT) => all.reduce((s, l) => s + l.signals[k], 0);
    const ratedAt = new Map(rows.filter((r) => r.kind === 'score').map((r) => [r.jobId, r.id]));
    const prefs = activePrefs(this.handle).sort((a, b) => Number(b.origin === 'user') - Number(a.origin === 'user') || (b.support ?? 0) - (a.support ?? 0) || a.id - b.id);
    return {
      rated: rated.length,
      ratedNames: [...rated].sort((a, b) => ratedAt.get(b.jobId)! - ratedAt.get(a.jobId)!).slice(0, 3)
        .flatMap((l) => this.company(l.jobId) ?? []),
      agreement: agreement(ps, this.now()),
      differ: differ(ps),
      prefs: prefs.map((p) => ({ id: p.id, text: p.text, criterion: p.criterion as BreakdownKey | null, origin: p.origin as 'learned' | 'user', support: p.support })),
      use: useLearned(this.handle),
      signals: { rated: rated.length, movedBack: sum('moved_back'), applied: sum('applied'), pass: sum('pass'), ok: sum('ok'), weight },
      // A stale running row reads as what learn() will mark it; a read writes nothing.
      run: last ? runView(last.state === 'running' && last.startedAt < this.staleBefore() ? { ...last, state: 'failed', error: this.timedOut() } : last) : null,
    };
  }

  addPref(text: string): LearningData {
    this.db.transaction(() => {
      if (activePrefs(this.handle).length >= PREFS_MAX) throw new ConflictException(copy.learning.full);
      const at = new Date(this.now());
      this.db.insert(learnedPrefs).values({ text, origin: 'user', state: 'active', createdAt: at, updatedAt: at }).run();
    });
    return this.data();
  }

  /** An edit makes the preference the user's ("written by you"); only an active one is edited. Saved unchanged (after the trim) it
   * changes nothing: a learned one stays learned, at its rev. */
  editPref(id: number, text: string): LearningData {
    this.db.transaction(() => {
      const p = this.pref(id);
      if (p.state !== 'active') throw new ConflictException(copy.learning.changed);
      const trimmed = text.trim();
      if (trimmed === p.text) return;
      this.db.update(learnedPrefs).set({ text: trimmed, origin: 'user', rev: p.rev + 1, updatedAt: new Date(this.now()) }).where(eq(learnedPrefs.id, id)).run();
    });
    return this.data();
  }

  /** Delete (active → deleted) and its Undo (deleted → active, refused at the cap); asking for the state it has changes nothing. */
  setPrefState(id: number, state: 'deleted' | 'active'): LearningData {
    this.db.transaction(() => {
      const p = this.pref(id);
      if (p.state === state) return;
      const from = state === 'deleted' ? 'active' : 'deleted';
      if (p.state !== from) throw new ConflictException(copy.learning.changed);
      if (state === 'active' && activePrefs(this.handle).length >= PREFS_MAX) throw new ConflictException(copy.learning.full);
      const at = new Date(this.now());
      this.db.update(learnedPrefs).set({ state, rev: p.rev + 1, updatedAt: at, deletedAt: state === 'deleted' ? at : null }).where(eq(learnedPrefs.id, id)).run();
    });
    return this.data();
  }

  /** The job's company as its card names it. */
  private company(jobId: number): string | null {
    const byHand = this.db.select({ byHand: jobs.byHand }).from(jobs).where(eq(jobs.id, jobId)).get()?.byHand ?? false;
    return cardCompany(this.db.select().from(runs).where(eq(runs.jobId, jobId)).orderBy(asc(runs.id)).all(), byHand);
  }

  private pref(id: number) {
    const p = this.db.select().from(learnedPrefs).where(eq(learnedPrefs.id, id)).get();
    if (!p) throw new NotFoundException(copy.learning.notFound(id));
    return p;
  }
}

/** A cited job counts when its sent lesson shows a gap of 1 or more in the item's direction on its criterion, or on the overall for an
 * overall-only job (I16); compared in integer tenths. A job not sent (unrated, signal-only, or past the 60) never counts. */
function counts(evidence: Evidence, jobId: number, criterion: BreakdownKey, direction: 'higher' | 'lower'): boolean {
  const e = evidence.get(jobId);
  const g = e?.gap[criterion] ?? (e?.overallOnly ? e.gap.overall : undefined);
  if (g === undefined) return false;
  const tenths = Math.round(g * 10);
  return direction === 'higher' ? tenths >= 10 : tenths <= -10;
}

const runView = (r: LearnRunRow): NonNullable<LearningData['run']> => ({
  state: r.state as 'running' | 'done' | 'failed',
  at: (r.finishedAt ?? r.startedAt).toISOString(),
  ...(r.error !== null && { error: r.error }),
});
