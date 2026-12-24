import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  effectiveSkills, errorMessage, postText, prompts, prove, SkillListCall, SkillMatchCall, skillScore, type ListSkill, type SkillEdits, type SkillsMode,
} from '@jh/shared';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AI_PAUSE, classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { AiTimeout, runTask, TIMEOUT_MS } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { jobs, profile, runs, skillList, skillMatches } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK } from '../jobs/jobs.service';
import { readOutput } from '../learning/state';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { putList, resumeKeyOf, skillSettings } from './state';

type About = { resumeText: string | null; linkedinText: string | null };
/** One unit of work: true when the next one must wait for `retryMs`. */
type Unit = () => Promise<boolean>;

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** The error's kind, and whether it is one the app waits out (never counted, never a pipeline pause), with the text the user reads. */
const failure = (e: unknown) => {
  const kind = classify(e);
  const ctx = e instanceof AiTimeout ? { message: e.message, minutes: e.ms / 60_000 } : { message: text(e) };
  return { waits: AI_PAUSE.includes(kind), error: errorMessage(kind, ctx) };
};

/** Matches each scored job's skills beside the pipeline: one call at a time, the queue is the `skill_matches` rows. Its errors never
 * fail or pause a pipeline run. */
@Injectable()
export class SkillsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('skills');
  private readonly ac = new AbortController();
  private busy = false;
  private timer?: NodeJS.Timeout;
  /** After an account error, no call starts before this time, whatever triggers come. */
  private notBefore = 0;
  retryMs = 600_000;
  timeoutMs = TIMEOUT_MS.skillMatch;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(PipelineService) private readonly pipeline: PipelineService,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
  ) {}

  private get db() {
    return this.handle.db;
  }

  onModuleInit(): void {
    this.pipeline.onScoreDone((jobId) => void this.ensure(jobId));
    // A call the process died in costs no attempt.
    this.db.update(skillMatches).set({ state: 'queued', attempts: sql`${skillMatches.attempts} - 1` }).where(eq(skillMatches.state, 'running')).run();
    this.db.update(skillList).set({ state: 'none' }).where(eq(skillList.state, 'running')).run();
    this.kick();
  }

  onModuleDestroy(): void {
    clearTimeout(this.timer);
    this.ac.abort(new Error('Skills worker stopped'));
  }

  /** The score hook's rule, run inside the score's transaction: writes a row or nothing, never throws. True when it queued. */
  ensure(jobId: number): boolean {
    try {
      const key = resumeKeyOf(this.about());
      const read = this.newestRead(jobId);
      if (skillSettings(this.handle).mode === 'off' || key === null || !read) return false;
      this.trigger();
      const row = this.row(jobId);
      if (row?.state === 'queued' || row?.state === 'running') return false;
      if (row?.state === 'done' && row.readRunId === read.id && row.resumeKey === key) return false;
      // A Done job is matched only while it still has its page: re-scoring everything must not queue years of old jobs.
      const status = this.db.select({ s: jobs.status }).from(jobs).where(eq(jobs.id, jobId)).get()?.s;
      if (status === 'done' && !(row?.pageReadId === read.id && row.pageText !== null)) return false;
      this.enqueue(jobId);
      return true;
    } catch (e) {
      this.log.warn({ event: 'skill-match-failed', jobId, error: text(e) });
      return false;
    }
  }

  /** Match this job now, or again. */
  queue(jobId: number): void {
    this.trigger();
    const state = this.row(jobId)?.state;
    if (state !== 'queued' && state !== 'running') this.enqueue(jobId);
  }

  setMode(mode: SkillsMode): void {
    this.notBefore = 0; // switching the mode is the user forcing a try
    putList(this.handle, { mode });
    if (mode === 'off') this.db.update(skillMatches).set({ pageText: null }).run();
    else this.trigger();
  }

  /** A new request: a failed list is tried again, and the loop starts once the caller's transaction is over. */
  private trigger(): void {
    this.db.update(skillList).set({ state: 'none' }).where(eq(skillList.state, 'failed')).run();
    queueMicrotask(() => this.kick());
  }

  private enqueue(jobId: number): void {
    const set = { state: 'queued' as const, attempts: 0, error: null, queuedAt: new Date(this.now()) };
    this.db.insert(skillMatches).values({ jobId, ...set }).onConflictDoUpdate({ target: skillMatches.jobId, set }).run();
    this.log.log({ event: 'skill-match-queued', jobId });
  }

  private row(jobId: number) {
    return this.db.select().from(skillMatches).where(eq(skillMatches.jobId, jobId)).get();
  }

  newestRead(jobId: number) {
    return this.db.select({ id: runs.id, outputJson: runs.outputJson }).from(runs)
      .where(and(eq(runs.jobId, jobId), eq(runs.kind, 'read'), eq(runs.state, 'done'))).orderBy(desc(runs.id)).limit(1).get();
  }

  about(): About {
    return this.db.select({ resumeText: profile.resumeText, linkedinText: profile.linkedinText }).from(profile).where(eq(profile.id, 1)).get()!; // row 1 always exists (db.ts)
  }

  private later(ms = this.retryMs): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.kick(), ms);
    this.timer.unref();
  }

  /** Starts the next unit of work unless one runs; each finished unit kicks again, so nothing queued meanwhile is missed. */
  private kick(): void {
    if (this.busy || this.ac.signal.aborted) return;
    const failed = (e: unknown) => {
      this.log.error({ event: 'skill-worker-failed', error: text(e) });
      this.later();
    };
    this.notBefore = Math.min(this.notBefore, this.now() + this.retryMs); // a clock stepped back must not stretch the hold, or the timer
    const held = this.notBefore - this.now();
    if (held > 0) return this.later(held);
    try {
      const unit = this.next();
      if (!unit) return;
      this.busy = true;
      void unit().then(
        (wait) => {
          this.busy = false;
          if (wait) this.later();
          else this.kick();
        },
        (e) => {
          this.busy = false;
          failed(e);
        },
      );
    } catch (e) {
      failed(e);
    }
  }

  private next(): Unit | undefined {
    const s = skillSettings(this.handle);
    if (s.mode !== 'shadow') return undefined;
    // No call is in flight here, so a `running` row is one whose settle write failed. Its call was paid for and counts, so a row
    // that can never be written stops at two.
    this.db.update(skillMatches).set({
      state: sql`CASE WHEN ${skillMatches.attempts} >= 2 THEN 'failed' ELSE 'queued' END`,
      error: sql`CASE WHEN ${skillMatches.attempts} >= 2 THEN 'The result could not be saved.' ELSE ${skillMatches.error} END`,
    }).where(eq(skillMatches.state, 'running')).run();
    const job = this.db.select({ jobId: skillMatches.jobId }).from(skillMatches).where(eq(skillMatches.state, 'queued'))
      .orderBy(asc(skillMatches.queuedAt), asc(skillMatches.jobId)).limit(1).get();
    const about = this.about();
    const key = resumeKeyOf(about);
    const list = key !== null && s.resumeKey === key && s.state === 'done' ? s.list : null;
    const failed = key !== null && s.resumeKey === key && s.state === 'failed'; // waits for a trigger, or another resume
    const wanted = key !== null && !list && !failed;
    // Looks again by itself only while something waits: a resume added later, or a pause that ends, needs no trigger.
    const wait = () => {
      if (job) this.later();
      return undefined;
    };
    if (this.pipeline.state().aiPaused) {
      if (wanted) this.later();
      return wait();
    }
    if (wanted) return () => this.makeList(about, key);
    if (!list || key === null) return wait();
    return job && (() => this.match(job.jobId, about, key, list, s.edits, s.window));
  }

  /** `failure`, and an account error also holds every further call back for `retryMs`. */
  private failed(e: unknown) {
    const f = failure(e);
    if (f.waits) this.notBefore = this.now() + this.retryMs;
    return f;
  }

  /** runTask's abort is the provider's to honour; the race bounds a call that ignores it. */
  private async call<S extends z.ZodType>(task: 'skillList' | 'skillMatch', prompt: string, schema: S) {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        runTask(this.models, task, prompt, schema, this.ac.signal, this.timeoutMs),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new AiTimeout(this.timeoutMs)), this.timeoutMs);
          timer.unref();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async makeList(about: About, key: string): Promise<boolean> {
    putList(this.handle, { resumeKey: key, state: 'running', error: null });
    for (let attempt = 1; ; attempt++) {
      const started = this.now();
      try {
        const res = await this.call('skillList', prompts.skillList(about, new Date(started).getFullYear()), SkillListCall);
        if (this.ac.signal.aborted) return false;
        putList(this.handle, { listJson: JSON.stringify(res.output.skills), state: 'done' });
        this.log.log({ event: 'skill-list-done', skills: res.output.skills.length, ms: this.now() - started, costUsd: res.costUsd });
        return false;
      } catch (e) {
        if (this.ac.signal.aborted) return false;
        const { waits, error } = this.failed(e);
        this.log.warn({ event: 'skill-list-failed', attempt, error });
        if (waits) {
          putList(this.handle, { state: 'none', error });
          return true;
        }
        if (attempt === 2) {
          putList(this.handle, { state: 'failed', error });
          return false;
        }
        // The second try is a new call: only if one would still be made for this resume.
        if (skillSettings(this.handle).mode !== 'shadow' || this.pipeline.state().aiPaused || resumeKeyOf(this.about()) !== key) {
          putList(this.handle, { state: 'none' });
          return false;
        }
      }
    }
  }

  private async match(jobId: number, about: About, key: string, list: ListSkill[], edits: SkillEdits, window: number): Promise<boolean> {
    const claimed = this.db.update(skillMatches).set({ state: 'running', attempts: sql`${skillMatches.attempts} + 1` })
      .where(and(eq(skillMatches.jobId, jobId), eq(skillMatches.state, 'queued'))).returning().get()!; // next() just read it queued
    const mine = and(eq(skillMatches.jobId, jobId), eq(skillMatches.state, 'running'), eq(skillMatches.attempts, claimed.attempts));
    const read = this.newestRead(jobId);
    const stale = () => this.newestRead(jobId)?.id !== read?.id || resumeKeyOf(this.about()) !== key;
    const requeue = { state: 'queued' as const, attempts: 0, error: null };
    const started = this.now();
    try {
      const post = readOutput(read);
      if (!read || !post) throw new Error(`No finished read for job ${jobId}`);
      const page = claimed.pageReadId === read.id ? claimed.pageText : null;
      const skills = effectiveSkills(list, edits, { window, year: new Date(started).getFullYear() });
      const names = skills.filter((s) => s.state !== 'no').map((s) => s.name); // 'no' is only ever the user's own "never"
      const res = await this.call('skillMatch', prompts.skillMatch(page ?? postText(post), about, names), SkillMatchCall);
      if (this.ac.signal.aborted) return false;
      if (stale()) {
        this.db.update(skillMatches).set(requeue).where(mine).run();
        return false;
      }
      const reply = prove(res.output, [about.resumeText ?? '', about.linkedinText ?? ''].join('\n'));
      const ms = this.now() - started;
      const { changes } = this.db.update(skillMatches).set({
        state: 'done', error: null, readRunId: read.id, resumeKey: key, source: page === null ? 'summary' : 'page',
        replyJson: JSON.stringify(reply), model: res.model, costUsd: res.costUsd, ms, matchedAt: new Date(this.now()),
      }).where(mine).run();
      if (!changes) return false;
      // Only the text this match was made from: a running re-read may have saved a newer one.
      this.db.update(skillMatches).set({ pageText: null }).where(and(eq(skillMatches.jobId, jobId), eq(skillMatches.pageReadId, read.id))).run();
      const result = skillScore(reply, skills);
      this.log.log({ event: 'skill-match-done', jobId, ms, costUsd: res.costUsd, number: result.score, limit: result.limit?.by ?? null });
      return false;
    } catch (e) {
      if (this.ac.signal.aborted) return false;
      const { waits, error } = this.failed(e);
      this.log.warn({ event: 'skill-match-failed', jobId, attempt: claimed.attempts, error });
      const set = stale() ? requeue
        : waits ? { state: 'queued' as const, attempts: claimed.attempts - 1, error }
        : { state: claimed.attempts >= 2 ? 'failed' as const : 'queued' as const, error };
      this.db.update(skillMatches).set(set).where(mine).run();
      return waits;
    }
  }
}
