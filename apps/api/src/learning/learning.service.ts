import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import {
  agreement, byJob, COMMENTS_MAX, copy, DELETED_MAX, differ, Distilled, errorMessage, isSignal, LEARN_EVERY, LEARN_MIN, LEARN_RUN_SAYS, LEARN_TIMEOUT_MS, lessons, lessonStats, newLessons, normText, PREF_ID, PREFS_MAX, RULE_ID, RULES_MAX,
  foldNotes, LESSONS_MAX, PREF_TEXT_MAX, prompts, round1, sameScores, SIGNAL_WEIGHT, BREAKDOWN_KEYS,
  type BreakdownKey, type CommentLesson, type DistillLesson, type LearnedRule, type LearningData, type Lesson, type ParseOutput, type Preferences, type RatingRow, type RuleBrief, type ScoreKey, type ScoreOutput,
} from '@jh/shared';
import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { AI_PAUSE, classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { AiTimeout, runTask } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { jobs, learnedPrefs, learnRuns, profile, runs, statusEvents } from '../db/schema';
import { DB } from '../db/tokens';
import { cardCompany, CLOCK, JobsService } from '../jobs/jobs.service';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { activePrefs, activeRules, backing, commentCursor, commentJobs, gapCells, learnedOf, lessonCount, byLineage, moveBackEvents, moveBacksByLineage, newestDoneRun, newestRun, overallCounts, readOutput, ratingRows, ruleMin, ruleStates, scoreOutput, storedPairs, useLearned, type CommentJob, type LearnedPrefRow, type LearnRunRow } from './state';

/** Per sent job: the user's rating minus the pre-adjustment AI value, per key, and whether its overall may count (I16).
 * `sent`: the lesson went to the model (only those can be cited); every rated job is here, for what the lessons show as a whole. */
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
    const comments = commentJobs(this.handle);
    if (lessonCount(this.handle, rows, comments) < LEARN_MIN) return;
    // The cursor is the newest run in any state: a failing distill is not re-fired on every write (Try again is manual).
    if (newLessons(rows, last?.maxEventId ?? 0, comments, commentCursor(this.handle)) >= LEARN_EVERY) this.learn({ fresh: false, trigger: 'auto' });
  }

  /** Starts a run: the checks and the running row commit synchronously (I2), the one AI call (I4) runs after this returns. A normal
   * request while a run is running returns that run; so does a fresh one while a fresh one runs. */
  learn({ fresh, trigger }: { fresh: boolean; trigger: 'auto' | 'manual' }): { runId: number } {
    const started = this.db.transaction(() => {
      const rows = ratingRows(this.handle);
      const comments = commentJobs(this.handle);
      const { rated, weight, lessons: lessonsN } = lessonStats(rows, comments.map((c) => c.jobId));
      if (lessonsN < LEARN_MIN) throw new ConflictException(copy.learning.tooFew(lessonsN));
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
      const rules = activeRules(this.handle);
      const { sent, evidence, sentComments } = this.distill(rows, rated, comments);
      const moves = moveBacksByLineage(this.handle);
      const p = this.db.select({ prefsJson: profile.prefsJson, n: profile.learnRuleMin }).from(profile).where(eq(profile.id, 1)).get()!; // row 1 always exists (db.ts)
      // Each kind keeps its own newest DELETED_MAX: deleted rules must not push deleted preferences out of the prompt.
      const deleted = (['pref', 'dealbreaker'] as const).flatMap((kind) => this.db.select().from(learnedPrefs).where(and(eq(learnedPrefs.state, 'deleted'), eq(learnedPrefs.kind, kind)))
        .orderBy(desc(sql`coalesce(${learnedPrefs.deletedAt}, ${learnedPrefs.updatedAt})`), desc(learnedPrefs.id)).limit(DELETED_MAX).all());
      const prompt = prompts.learn({
        lessons: sent,
        own: active.filter((x) => x.origin === 'user').map((x) => x.text),
        current: fresh ? [] : learned.map(({ id, text }) => ({ id, text })),
        deleted: deleted.map((d) => ({ text: d.text, at: (d.deletedAt ?? d.updatedAt).toISOString().slice(0, 10) })),
        preferences: JSON.parse(p.prefsJson) as Preferences,
        comments: sentComments,
        rules: fresh ? [] : rules.map((r) => ({ id: r.id, text: r.text, movedBack: (moves.get(r.lineageId ?? -1) ?? []).map((j) => this.brief(j)) })),
        dropped: newestDoneRun(this.handle)?.droppedJson ?? [],
        ruleMin: p.n,
      });
      const { id } = this.db.insert(learnRuns).values({
        state: 'running', fresh, trigger, rated: lessonsN, weight, maxEventId: rows.at(-1)?.id ?? 0, maxStatusEventId: this.db.select({ m: sql<number>`coalesce(max(${statusEvents.id}), 0)` }).from(statusEvents).get()!.m,
        jobIds: sent.map((l) => l.job), sentIds: [...learned, ...rules].map((x) => ({ id: x.id, rev: x.rev })), startedAt: new Date(this.now()),
      }).returning({ id: learnRuns.id }).get();
      return { runId: id, start: { prompt, evidence, sentComments: new Set(sentComments.map((c) => c.job)) } };
    });
    if (started.start) {
      this.log.log({ event: 'learn-start', runId: started.runId, trigger, fresh });
      void this.call(started.runId, started.start.prompt, started.start.evidence, started.start.sentComments);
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

  private async call(runId: number, prompt: string, evidence: Evidence, sentComments: Set<number>): Promise<void> {
    const epoch = this.pipeline.authEpoch;
    try {
      // ponytail: nothing aborts a learn call on shutdown; a process that dies mid-call leaves it to the boot rule (I14).
      // runTask aborts at the bound, but a model that ignores the abort would hold the run open: the race fails it anyway.
      let timer: NodeJS.Timeout | undefined;
      const bound = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new AiTimeout(this.timeoutMs)), this.timeoutMs)));
      const { output, model } = await Promise.race([runTask(this.models, 'learn', prompt, Distilled, new AbortController().signal, this.timeoutMs), bound])
        .finally(() => clearTimeout(timer));
      this.finish(runId, output, model, evidence, sentComments);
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
  private finish(runId: number, output: Distilled, model: string, evidence: Evidence, sentComments: Set<number>): void {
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
      const { log, dropped } = this.finishRules(run, output.dealbreakers, evidence, sentComments, at);
      this.db.update(learnRuns).set({ state: 'done', model, finishedAt: at, droppedJson: dropped.length ? dropped : null }).where(eq(learnRuns.id, runId)).run();
      this.log.log({ event: 'learn-rules', runId, ...log });
    });
  }

  /** The learned dealbreakers (design section 4, round 4), inside finish's transaction: a rule needs a backing job (a comment the run sent, or
   * a sent lesson rated under the line); an unchanged restate keeps its lineage and so its move-back count; a paused rule leaves, its text
   * recorded as dropped, and a dropped text returns only on a backing newer than the drop (the zombie guard); rows the user changed since
   * the run started are never touched. `dropped` goes to the run's `dropped_json` (written by finish). */
  private finishRules(run: LearnRunRow, items: Distilled['dealbreakers'], evidence: Evidence, sentComments: Set<number>, at: Date) {
    const log = { written: 0, ignored: 0, replaced: 0, turnedOff: 0, kept: 0, dropped: 0, citedDropped: 0, unbacked: 0, zombie: 0, covered: 0, malformed: 0, stale: 0, twin: 0, full: 0 };
    const { n, p } = this.db.select({ n: profile.learnRuleMin, p: profile.prefsJson }).from(profile).where(eq(profile.id, 1)).get()!; // row 1 always exists (db.ts)
    const prefs = JSON.parse(p) as Partial<Preferences>;
    const sentRev = new Map(run.sentIds.map((s) => [s.id, s.rev]));
    // No two active rows share a text (the Rejected card names a rule only when exactly one text was hit): `live` is read once, before
    // the loop (which stores nothing until after it); `taken` holds the texts the loop has accepted.
    const live = activeRules(this.handle);
    const cur = live.filter((r) => sentRev.get(r.id) === r.rev); // a row changed since the distill is never touched (I18)
    const moves = moveBackEvents(this.handle);
    const mb = byLineage(moves);
    const lastMove = new Map<number, number>(); // a lineage's newest move-back time
    for (const e of moves) lastMove.set(e.lineageId, Math.max(lastMove.get(e.lineageId) ?? 0, e.at));
    const paused = cur.filter((r) => (mb.get(r.lineageId ?? -1)?.length ?? 0) >= n);
    const replacedRows = this.db.select({ t: learnedPrefs.text, u: learnedPrefs.updatedAt, l: learnedPrefs.lineageId }).from(learnedPrefs)
      .where(and(eq(learnedPrefs.kind, 'dealbreaker'), eq(learnedPrefs.state, 'replaced'))).all();
    // ponytail: reads every done run's droppedJson each finish; fine while runs number in the hundreds.
    // upgrade path: read only the runs whose dropped_json is not null, or keep one dropped-texts table.
    const drops = [
      ...this.db.select({ at: learnRuns.finishedAt, d: learnRuns.droppedJson }).from(learnRuns).where(eq(learnRuns.state, 'done')).all()
        .flatMap((r) => (r.d ?? []).map((t) => ({ ts: r.at?.getTime() ?? 0, t }))),
      ...paused.map((r) => ({ ts: at.getTime(), t: r.text })),
      // A rule the user deleted comes back only on backing newer than the delete and the lineage's newest move-back, like a dropped one.
      ...this.db.select({ t: learnedPrefs.text, d: learnedPrefs.deletedAt, u: learnedPrefs.updatedAt, l: learnedPrefs.lineageId }).from(learnedPrefs)
        .where(and(eq(learnedPrefs.kind, 'dealbreaker'), eq(learnedPrefs.state, 'deleted'))).all()
        .map((r) => ({ ts: Math.max((r.d ?? r.u).getTime(), lastMove.get(r.l ?? -1) ?? 0), t: r.t })),
      // A replaced row whose lineage reached the move-back count was paused when something replaced it (a rollback replaces paused rules
      // too): its text is no more learnable by itself than a dropped one, so it is dropped at the later of the replacement and the
      // lineage's newest move-back. A text that returns is always a new lineage at 0 (I5); this is the one rule that lets it.
      ...replacedRows.filter((r) => (mb.get(r.l ?? -1)?.length ?? 0) >= n)
        .map((r) => ({ ts: Math.max(r.u.getTime(), lastMove.get(r.l ?? -1) ?? 0), t: r.t })),
    ];
    // A rule the user switched off keeps its switch when the same text is written again as a new row. The user's newest word on a text
    // wins: the newest row (updatedAt, then id) of that text, active or replaced, says it, so a later switch back on is not undone.
    const newestOn = new Map<string, boolean | null>();
    for (const r of this.db.select({ t: learnedPrefs.text, on: learnedPrefs.userOn }).from(learnedPrefs)
      .where(and(eq(learnedPrefs.kind, 'dealbreaker'), inArray(learnedPrefs.state, ['active', 'replaced']))).orderBy(asc(learnedPrefs.updatedAt), asc(learnedPrefs.id)).all()) newestOn.set(normText(r.t), r.on);
    const bk = backing(this.handle);
    const backed = (j: number) => (bk.get(j)?.comment != null && sentComments.has(j)) || (bk.get(j)?.below === true && evidence.get(j)?.sent === true);
    const backingAt = (j: number) => Math.max(bk.get(j)?.commentAt ?? 0, bk.get(j)?.below ? (bk.get(j)?.overallAt ?? 0) : 0);
    const chips = (prefs.dealbreakers ?? []).map(normText);
    // A quote is verified when it is a chip, or at least 3 words found in the note: a word or two is found in any note.
    const quoteFound = (q: string) => chips.includes(normText(q)) || (normText(q).split(/\s+/).length >= 3 && normText(prefs.note ?? '').includes(normText(q)));
    const dropped: string[] = [];
    const restated = new Set<number>();
    const named = new Set<number>(); // source rows an item names, stored or not: a `replaces` never blocks one (the sweep decides its fate)
    const replacedIds = new Set<number>();
    const replace = (r: { id: number }) => {
      replacedIds.add(r.id);
      this.db.update(learnedPrefs).set({ state: 'replaced', updatedAt: at }).where(eq(learnedPrefs.id, r.id)).run();
      log.replaced++;
    };
    type Made = { text: string; jobs: number[]; fromRow: LearnedPrefRow | null; same: boolean; block: 'conflict' | 'newer' | null; blockWhy: string | null; userOn: boolean | null; replaces: number | null };
    const made: Made[] = [];
    const taken = new Set<string>();
    if (items === null) log.malformed++;
    for (const d of items ?? []) {
      if (d === null) { log.malformed++; continue; }
      const text = d.text.trim();
      const key = normText(text);
      let bad = false; // a malformed id counts once for the item
      const parse = (x: string | null) => {
        if (x === null) return null;
        const m = RULE_ID.exec(x);
        if (m) return Number(m[1]);
        bad = true;
        return null;
      };
      const from = parse(d.from);
      const replaces = parse(d.replaces);
      // An item that names no source row but has the text of a row this run sent restates that row.
      const fromRow = cur.find((r) => r.id === from) ?? cur.find((r) => normText(r.text) === key) ?? null;
      if (fromRow) named.add(fromRow.id);
      if (chars(text) < 1 || chars(text) > PREF_TEXT_MAX) { log.malformed++; continue; }
      if (chips.includes(key)) { log.covered++; continue; } // the user's own chip already says it
      if (bad) log.malformed++; // counted malformed and still written (the id is dropped): the counters are per reason, not a partition of the items
      if (from !== null && sentRev.has(from) && !cur.some((r) => r.id === from)) { log.stale++; continue; } // the row changed under the run
      if (fromRow && restated.has(fromRow.id)) { log.malformed++; continue; } // one item per source row; the model's output is untrusted
      // Another active row already has this text (changed or added under the run, or an item rewriting one row into another's text): skip.
      if (live.some((r) => r.id !== fromRow?.id && normText(r.text) === key)) { log.twin++; continue; }
      const cited = [...new Set(d.jobs)];
      const jobs = cited.filter(backed);
      log.citedDropped += cited.length - jobs.length;
      if (!jobs.length) { log.unbacked++; continue; }
      const same = fromRow !== null && normText(fromRow.text) === key;
      if (same && paused.includes(fromRow)) { restated.add(fromRow.id); replace(fromRow); dropped.push(fromRow.text); continue; }
      if (!same) {
        const hits = drops.filter((x) => normText(x.t) === key).map((x) => x.ts);
        // A skipped zombie leaves its source row unrestated, so the sweep below pauses, keeps or replaces it like any row the run left out.
        if (hits.length && !jobs.some((j) => backingAt(j) > Math.max(...hits))) { log.zombie++; continue; }
      }
      if (taken.has(key)) { log.malformed++; continue; } // the same text twice in one run: the first item wins
      taken.add(key);
      if (fromRow) restated.add(fromRow.id);
      const userOn = fromRow?.userOn ?? (newestOn.get(key) === false ? false : null);
      let { block, blockWhy } = fromRow ?? { block: null, blockWhy: null };
      // A restate keeps a conflict block only while its quote is still in the note or chips (or was the run's own unverified word).
      if (block === 'conflict' && !(blockWhy?.startsWith(LEARN_RUN_SAYS) || (blockWhy != null && quoteFound(blockWhy)))) { block = null; blockWhy = null; }
      const c = Array.from(d.conflict?.trim() ?? '').slice(0, PREF_TEXT_MAX).join('');
      if (c) { block = 'conflict'; blockWhy = quoteFound(c) ? c : `${LEARN_RUN_SAYS} it conflicts with "${c}"`; }
      // An unchanged restate keeps the old row's jobs that still back it (the sweep's test): the run sees only the newest COMMENTS_MAX comments,
      // so citing what it was given must not drop backing it could not cite. A rewrite is a new claim and takes only what the run cited.
      const kept = same && !run.fresh ? (fromRow.jobsJson ?? []).filter((j) => bk.has(j)) : [];
      made.push({ text, jobs: [...new Set([...jobs, ...kept])], fromRow, same, block, blockWhy, userOn, replaces });
    }
    for (const r of cur) {
      if (restated.has(r.id)) continue;
      const support = (r.jobsJson ?? []).filter((j) => bk.has(j)).length;
      if (paused.includes(r)) { replace(r); dropped.push(r.text); }
      else if (!run.fresh && support >= n) {
        log.kept++;
        if (support !== r.support) this.db.update(learnedPrefs).set({ support }).where(eq(learnedPrefs.id, r.id)).run();
      } else replace(r);
    }
    // Restated rows go first, then the best supported (stable on ties): the trim removes only new rows.
    const room = RULES_MAX - (live.length - replacedIds.size - made.filter((m) => m.fromRow).length); // every replaced row is one of `live`
    const keep = [...made].sort((a, b) => Number(b.fromRow !== null) - Number(a.fromRow !== null) || b.jobs.length - a.jobs.length).slice(0, Math.max(0, room));
    // Rows are written in rank order, least supported first, ties by item order: the better supported (or later) row gets the higher id, so it is
    // newer in this run and in every later one. The learn prompt lists rules by stored support desc, then id desc (activeRules); the page and score prompt by current support (ruleStates).
    const insert = [...keep].sort((a, b) => a.jobs.length - b.jobs.length || made.indexOf(a) - made.indexOf(b));
    log.full = made.length - keep.length; // items trimmed by room
    const successor = new Map<number, number>(); // a stored restate's old row id -> its new row id
    const newId = new Map<(typeof insert)[number], number>();
    const lineage = new Map<(typeof insert)[number], number>(); // a stored item's lineage origin: a new row is newer than every existing rule
    for (const m of insert) {
      const row = this.db.insert(learnedPrefs).values({
        text: m.text, origin: 'learned', kind: 'dealbreaker', state: 'active', support: m.jobs.length, jobsJson: m.jobs, block: m.block, blockWhy: m.blockWhy,
        userOn: m.userOn, learnRunId: run.id, createdAt: at, updatedAt: at,
      }).returning({ id: learnedPrefs.id }).get();
      const lin = m.same ? (m.fromRow!.lineageId ?? row.id) : row.id;
      this.db.update(learnedPrefs).set({ lineageId: lin }).where(eq(learnedPrefs.id, row.id)).run();
      lineage.set(m, lin);
      if (m.fromRow) { replace(m.fromRow); successor.set(m.fromRow.id, row.id); }
      newId.set(m, row.id);
      log.written++;
      if (m.block === 'conflict') log.ignored++;
    }
    for (const m of insert) {
      if (m.replaces === null) continue;
      // A replaces switches the older rule off only when the replacing rule can itself reject after this run (the predicate ruleStates uses:
      // on = userOn ?? no block, backed by n) and is NEWER than its target (later lineage origin). An older->newer edge never applies, so
      // a mutual pair or a cycle of any length leaves its newest rule on.
      if (m.jobs.length < n || !(m.userOn ?? m.block === null)) continue;
      const mine = lineage.get(m)!;
      // A replaces that names a row this run restated (and stored) blocks that row's new row, unless it is the item's own row.
      const next = successor.get(m.replaces);
      if (next !== undefined) {
        const other = insert.find((x) => newId.get(x) === next)!;
        const newer = mine - lineage.get(other)!;
        if (newer <= 0) continue; // also the item's own row
        this.db.update(learnedPrefs).set({ block: 'newer', blockWhy: m.text, updatedAt: at }).where(eq(learnedPrefs.id, next)).run();
        log.turnedOff++;
        continue;
      }
      if (replacedIds.has(m.replaces) || named.has(m.replaces)) continue;
      const target = cur.find((r) => r.id === m.replaces);
      if (target && mine > (target.lineageId ?? target.id)) {
        this.db.update(learnedPrefs).set({ block: 'newer', blockWhy: m.text, updatedAt: at }).where(eq(learnedPrefs.id, target.id)).run();
        log.turnedOff++;
      }
    }
    log.dropped = dropped.length;
    return { log, dropped };
  }

  /** The lessons the prompt sends (rated jobs only: a signal-only lesson never reaches it), changed since the newest done run first,
   * then the heaviest, newest on ties, up to 60; and each one's evidence. */
  private distill(rows: RatingRow[], rated: Lesson[], comments: CommentJob[]): { sent: DistillLesson[]; evidence: Evidence; sentComments: CommentLesson[] } {
    const cursor = newestDoneRun(this.handle)?.maxEventId ?? 0;
    const before = lessons(rows.filter((r) => r.id <= cursor || r.source === 'migration')); // as newLessons
    const newest = new Map(rows.filter((r) => r.source !== 'migration').map((r) => [r.jobId, r.id])); // rows are in id order: the last one wins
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
      return {
        job: l.jobId,
        ...this.post(l.jobId),
        ai: aiPre,
        adjustments: BREAKDOWN_KEYS.filter((k) => (shown[k] ?? 0) !== 0).map((k) => ({ criterion: k, delta: shown[k]! })),
        you: l.ratings,
        notes: foldNotes(notesByJob.get(l.jobId) ?? []),
        signals: Object.fromEntries(Object.entries(l.signals).filter(([, c]) => c > 0)),
        weight: l.weight,
      };
    });
    const line = this.db.select({ b: profile.autoDismissBelow }).from(profile).where(eq(profile.id, 1)).get()!.b; // row 1 always exists (db.ts)
    // Sorted and cut to COMMENTS_MAX first: only the comments sent are briefed (a brief reads the job's runs).
    const sentComments = comments.map((c) => {
      // The newest done score run whose output parses: a newer unreadable one is skipped, as `dismissals` does.
      const ai = this.db.select().from(runs).where(and(eq(runs.jobId, c.jobId), eq(runs.kind, 'score'), eq(runs.state, 'done'))).orderBy(desc(runs.id)).all()
        .reduce<number | null>((got, r) => got ?? scoreOutput(r)?.score ?? null, null);
      return { c, ai, correction: ai !== null && ai >= line };
    }).sort((a, b) => Number(b.correction) - Number(a.correction) || b.c.at - a.c.at || b.c.eventId - a.c.eventId).slice(0, COMMENTS_MAX)
      .map(({ c, ai, correction }): CommentLesson => ({ ...this.brief(c.jobId), ai, line, comment: c.note, correction }));
    return { sent, evidence, sentComments };
  }

  /** A job's post fields as the learn prompt shows them: from its newest done read. */
  private post(jobId: number) {
    const parse = readOutput(this.db.select().from(runs).where(and(eq(runs.jobId, jobId), eq(runs.kind, 'read'), eq(runs.state, 'done'))).orderBy(desc(runs.id)).get());
    return { title: parse?.positionTitle ?? '', workMode: parse?.workMode ?? null, salary: parse?.salary ?? null, technologies: parse?.technologies ?? [] };
  }

  private brief(jobId: number): RuleBrief {
    return { job: jobId, ...this.post(jobId), company: this.company(jobId) ?? '' };
  }

  data(): LearningData {
    const rows = ratingRows(this.handle);
    const { all, rated, weight } = lessonStats(rows);
    const ps = storedPairs(this.handle, rows);
    const last = newestRun(this.handle);
    const sum = (k: keyof typeof SIGNAL_WEIGHT) => all.reduce((s, l) => s + l.signals[k], 0);
    const ratedAt = new Map(rows.filter((r) => r.kind === 'score' && r.source !== 'migration').map((r) => [r.jobId, r.id]));
    const comments = commentJobs(this.handle);
    const prefs = activePrefs(this.handle).sort((a, b) => Number(b.origin === 'user') - Number(a.origin === 'user') || (b.support ?? 0) - (a.support ?? 0) || a.id - b.id);
    return {
      lessons: lessonCount(this.handle, rows, comments),
      comments: comments.length,
      ruleMin: ruleMin(this.handle),
      dealbreakers: this.rules(comments),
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

  /** The active rules as the page shows them, by current support desc then id desc; each one's sources are the cited jobs that still back it, newest first. */
  private rules(comments: CommentJob[]): LearnedRule[] {
    const back = backing(this.handle, comments);
    const states = ruleStates(this.handle, comments, back);
    if (!states.length) return [];
    const briefs = new Map<number, RuleBrief>(); // rules cite overlapping jobs: a job's title and company are read once per call
    const brief = (jobId: number) => briefs.get(jobId) ?? briefs.set(jobId, this.brief(jobId)).get(jobId)!;
    const newest = (j: number) => Math.max(back.get(j)!.commentAt ?? 0, back.get(j)!.overallAt ?? 0);
    const chips = ((JSON.parse(this.db.select({ p: profile.prefsJson }).from(profile).where(eq(profile.id, 1)).get()!.p) as Partial<Preferences>).dealbreakers ?? []).map(normText);
    return states.map(({ row, support, moveBacks, on, state }) => ({
      id: row.id, text: row.text, state, on, support, moveBacks: moveBacks.length,
      block: row.block, blockWhy: row.blockWhy,
      conflictWith: row.block === 'conflict' ? (chips.includes(normText(row.blockWhy ?? '')) ? 'dealbreaker' : 'note') : null,
      sources: (row.jobsJson ?? []).filter((j) => back.has(j))
        .sort((a, b) => newest(b) - newest(a))
        .map((jobId) => ({ jobId, title: brief(jobId).title, company: brief(jobId).company, comment: back.get(jobId)!.comment, rating: back.get(jobId)!.overall })),
    }));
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
      if (p.kind === 'dealbreaker') throw new BadRequestException(copy.learning.ruleNoEdit);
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
      if (state === 'active') {
        const rule = p.kind === 'dealbreaker';
        const rules = rule ? activeRules(this.handle) : [];
        if (rule ? rules.length >= RULES_MAX : activePrefs(this.handle).length >= PREFS_MAX) throw new ConflictException(rule ? copy.learning.rulesFull : copy.learning.full);
        // No two active rules share a text: no run would heal the twins (finishRules keeps one per text).
        if (rule && rules.some((r) => normText(r.text) === normText(p.text))) throw new ConflictException(copy.learning.ruleTwin);
      }
      const at = new Date(this.now());
      this.db.update(learnedPrefs).set({ state, rev: p.rev + 1, updatedAt: at, deletedAt: state === 'deleted' ? at : null }).where(eq(learnedPrefs.id, id)).run();
    });
    return this.data();
  }

  /** Switches a learned rule on or off: the user's word (`userOn`) wins over a block, and the rev bump keeps a running learn run's finish off the row (I18).
   * A waiting or paused rule is refused: its switch would change nothing the scorer reads. */
  setRuleOn(id: number, on: boolean): LearningData {
    this.db.transaction(() => {
      const p = this.pref(id);
      if (p.kind !== 'dealbreaker') throw new BadRequestException(copy.learning.notRule);
      const s = ruleStates(this.handle).find((r) => r.row.id === id);
      if (!s) throw new ConflictException(copy.learning.changed);
      if (s.state === 'waiting') throw new ConflictException(copy.learning.ruleWaiting);
      if (s.state === 'paused') throw new ConflictException(copy.learning.rulePaused);
      this.db.update(learnedPrefs).set({ userOn: on, rev: p.rev + 1, updatedAt: new Date(this.now()) }).where(eq(learnedPrefs.id, id)).run();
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
