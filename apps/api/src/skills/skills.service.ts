import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  effectiveSkills, errorMessage, indexSkills, postText, prompts, prove, SkillListCall, SkillMatchCall, skillScore, type ListSkill, type SkillEdits, type SkillsMode,
} from '@jh/shared';
import { and, asc, eq, inArray, isNull, notExists, notInArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AI_PAUSE, classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { AiTimeout, runTask, TIMEOUT_MS } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { foldsOf } from '../jobs/duplicates';
import { jobs, runs, skillList, skillMatches } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK, JobsService, stoppedByFlag } from '../jobs/jobs.service';
import { readOutput } from '../learning/state';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import {
  type About, aboutOf, changedSources, failedNow, hashOf, LIST_FAILED, listDiff, listWanted, matchingOn, newestRead, type PrevList, putList, queueRow,
  readSettings, resumeKeyOf, retryList, skillSettings,
} from './state';

/** One unit of work: true when the next one must wait for `retryMs`. */
type Unit = () => Promise<boolean>;

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** The error's kind, and whether it is one the app waits out (never counted, never a pipeline pause), with the text the user reads. */
export const failure = (e: unknown) => {
  const kind = classify(e);
  const ctx = e instanceof AiTimeout ? { message: e.message, minutes: e.ms / 60_000 } : { message: text(e) };
  return { kind, waits: AI_PAUSE.includes(kind), error: errorMessage(kind, ctx) };
};

/** runTask's abort is the provider's to honour; the race bounds a call that ignores it. */
export async function bounded<S extends z.ZodType>(models: Models, task: 'skillList' | 'skillMatch' | 'reportSkills' | 'careerRead' | 'careerCompare' | 'resumeWording' | 'jobResume' | 'resumeAsk' | 'resumeFacts', prompt: string, schema: S, signal: AbortSignal, ms: number) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      runTask(models, task, prompt, schema, signal, ms),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AiTimeout(ms)), ms);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Matches each job's skills beside the pipeline: one call at a time, the queue is the `skill_matches` rows. Its errors never
 * fail or pause a pipeline run. It also makes the filter decisions that waited for a match (`sweepOwed`). */
@Injectable()
export class SkillsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('skills');
  private readonly ac = new AbortController();
  private busy = false;
  /** The latest list call's own stop. */
  private listAc?: AbortController;
  private timer?: NodeJS.Timeout;
  /** After an account error, no call starts before this time, whatever triggers come. */
  private notBefore = 0;
  private holdWhy = '';
  retryMs = 600_000;
  timeoutMs = TIMEOUT_MS.skillMatch;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(PipelineService) private readonly pipeline: PipelineService,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    @Inject(ProfileService) private readonly profiles: ProfileService,
    @Inject(JobsService) private readonly jobs: JobsService,
  ) {}

  private get db() {
    return this.handle.db;
  }

  onModuleInit(): void {
    this.pipeline.onRunEnded(() => this.kick());
    this.pipeline.onAiResumed(() => {
      this.notBefore = 0; // a try now: a Resume, a sign-in, or the usage limit's own reset
      this.kick();
    });
    this.jobs.onIngested(() => this.kick());
    this.profiles.onEffectiveChanged(() => {
      this.db.update(skillList).set({ heldKey: null, heldWhy: null }).run(); // a new text is read, whatever was stopped or undone
      this.wake();
    });
    // A list stored before the hashes: they are known only if it was made from the texts as they are.
    const s = readSettings(this.handle);
    const about = aboutOf(this.handle);
    if (s.state === 'done' && s.resumeKey === resumeKeyOf(about) && s.resumeHash === null && s.linkedinHash === null) {
      this.db.update(skillList).set({ resumeHash: hashOf(about.resumeText), linkedinHash: hashOf(about.linkedinText) }).run();
    }
    // A call the process died in costs no attempt.
    this.db.update(skillMatches).set({ state: 'queued', attempts: sql`${skillMatches.attempts} - 1` }).where(eq(skillMatches.state, 'running')).run();
    this.kick();
  }

  onModuleDestroy(): void {
    clearTimeout(this.timer);
    this.ac.abort(new Error('Skills worker stopped'));
  }

  /** Match this job now, or again. */
  queue(jobId: number): void {
    const state = this.db.select({ s: skillMatches.state }).from(skillMatches).where(eq(skillMatches.jobId, jobId)).get()?.s;
    if (state !== 'queued' && state !== 'running') queueRow(this.handle, jobId, this.now());
    this.wake();
  }

  setMode(mode: SkillsMode): void {
    this.notBefore = 0; // switching the mode is the user forcing a try
    putList(this.handle, { mode });
    if (mode === 'off') this.db.update(skillMatches).set({ pageText: null }).run();
    else retryList(this.handle);
    this.wake(); // off too: what waited for a match is decided without it
  }

  /** After an account error no call starts until the hold is over. */
  held(): boolean {
    return this.notBefore > this.now();
  }

  /** The account error the calls are held for; null when they are not. */
  holdError(): string | null {
    return this.held() ? this.holdWhy : null;
  }

  /** A call is in flight, or a queued match can start: what the shell holds the machine awake for. */
  working(): boolean {
    if (this.busy) return true;
    if (this.held() || this.pipeline.state().aiPaused || !matchingOn(readSettings(this.handle), aboutOf(this.handle))) return false;
    return !!this.db.select({ id: skillMatches.jobId }).from(skillMatches).where(eq(skillMatches.state, 'queued')).get();
  }

  /** A list left `running` with no call in flight (a restart, or its end could not be written). A call for texts that are no longer
   * the present ones, or for a changed source, is left to the hashes and switches; any other is still to be made. */
  private recoverList(): void {
    const s = readSettings(this.handle);
    if (s.state !== 'running') return;
    const about = aboutOf(this.handle);
    const moved = s.list && (changedSources(s, about).length > 0 || s.triedKey !== resumeKeyOf(about));
    putList(this.handle, { state: moved ? 'done' : 'none' });
  }

  /** Read again: a new list call, whatever the texts and switches say. */
  readAgain(): void {
    this.notBefore = 0; // the user forcing a try
    putList(this.handle, { state: 'none', heldKey: null, heldWhy: null });
    this.wake();
  }

  /** Ends the list read that is asked for or running; the stored list stays, and these texts are not read again by themselves. */
  stopRead(): void {
    putList(this.handle, { state: 'done', error: null, heldKey: resumeKeyOf(aboutOf(this.handle)), heldWhy: 'stopped' });
    this.listAc?.abort(new Error('Read stopped'));
    this.wake(); // queued matches no longer wait for the list
  }

  /** The loop starts once the caller's transaction is over. */
  wake(): void {
    queueMicrotask(() => this.kick());
  }

  private later(ms = this.retryMs): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.kick(), ms);
    this.timer.unref();
  }

  /** Rows whose call is over without its end written, and rows no call will come for. Only while no call is in flight. */
  private recover(): void {
    this.recoverList();
    // The call of a `running` row was paid for and counts, so a row that can never be written stops at two.
    this.db.update(skillMatches).set({
      queuedAt: sql`CASE WHEN ${skillMatches.attempts} >= 2 THEN ${sql.param(new Date(this.now()), skillMatches.queuedAt)} ELSE ${skillMatches.queuedAt} END`,
      state: sql`CASE WHEN ${skillMatches.attempts} >= 2 THEN 'failed' ELSE 'queued' END`,
      error: sql`CASE WHEN ${skillMatches.attempts} >= 2 THEN 'The result could not be saved.' ELSE ${skillMatches.error} END`,
    }).where(eq(skillMatches.state, 'running')).run();
    const s = readSettings(this.handle);
    const about = aboutOf(this.handle);
    // No list at all: the queued jobs cannot be matched. Not while other texts wait for their own call.
    if (!s.list && failedNow(s, about)) {
      this.db.update(skillMatches).set({ state: 'failed', error: LIST_FAILED }).where(eq(skillMatches.state, 'queued')).run();
    }
    // An account error of a call that is no longer to be made.
    if (s.state === 'done' && s.error !== null && !listWanted(s, about)) putList(this.handle, { error: null });
  }

  /** The one place that makes the filter decisions that waited for a match. One that throws stays owed, and the next kick tries it
   * again, at the latest after `retryMs`. */
  private sweepOwed(): void {
    const live = this.db.select({ id: runs.id }).from(runs).where(and(
      eq(runs.jobId, skillMatches.jobId), inArray(runs.kind, ['read', 'match', 'screen', 'research', 'score']), inArray(runs.state, ['queued', 'running']),
    ));
    const waits = matchingOn(readSettings(this.handle), aboutOf(this.handle));
    const owed = this.db.select({ job: jobs }).from(skillMatches).innerJoin(jobs, eq(jobs.id, skillMatches.jobId)).where(and(
      eq(skillMatches.owed, 1), isNull(jobs.archivedAt), notExists(live), waits ? notInArray(skillMatches.state, ['queued', 'running']) : undefined,
    )).all();
    const folds = foldsOf(this.handle);
    for (const { job } of owed) {
      // its judge or the user decides first; a folded copy's stays owed until it is a job again
      if (stoppedByFlag(job) || folds.has(job.id)) continue;
      try {
        const eff = this.db.transaction(() => {
          this.db.update(skillMatches).set({ owed: 0 }).where(eq(skillMatches.jobId, job.id)).run();
          return this.jobs.decide(job.id);
        });
        this.log.log({ event: 'skill-owed-decided', jobId: job.id, score: eff.score, by: eff.by });
      } catch (e) {
        this.log.error({ event: 'skill-owed-failed', jobId: job.id, error: text(e) });
        this.later(); // nothing else may be going on to kick
      }
    }
  }

  /** Makes the decisions that no longer wait, then starts the next unit of work unless one runs; each finished unit kicks again, so
   * nothing queued meanwhile is missed. */
  private kick(): void {
    if (this.ac.signal.aborted) return;
    const failed = (e: unknown) => {
      this.log.error({ event: 'skill-worker-failed', error: text(e) });
      this.later();
    };
    try {
      if (!this.busy) this.recover();
      this.sweepOwed();
      if (this.busy) return;
      this.notBefore = Math.min(this.notBefore, this.now() + this.retryMs); // a clock stepped back must not stretch the hold, or the timer
      const held = this.notBefore - this.now();
      if (held > 0) return this.later(held);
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
    if (s.mode !== 'on') return undefined;
    const about = aboutOf(this.handle);
    const key = resumeKeyOf(about);
    const job = this.db.select({ jobId: skillMatches.jobId }).from(skillMatches).where(eq(skillMatches.state, 'queued'))
      .orderBy(asc(skillMatches.queuedAt), asc(skillMatches.jobId)).limit(1).get();
    // The stored list stays in use while another is wanted, unless that one can be made now.
    const list = key !== null ? s.list : null;
    const wanted = listWanted(s, about);
    // Looks again by itself only while something waits: a resume added later, or a pause that ends, needs no trigger.
    const wait = () => {
      if (job) this.later();
      return undefined;
    };
    if (this.pipeline.state().aiPaused) {
      if (wanted) this.later();
      return wait();
    }
    if (wanted) return () => this.makeList(about, key!); // wanted only with a text
    if (!list) return wait();
    return job && (() => this.match(job.jobId, about, s.resumeKey, list, s.edits, s.window));
  }

  /** `failure`, and an account error also holds every further call back for `retryMs`. `epoch`: the pipeline's `authEpoch` when the
   * call began. `outdated`: it failed with a login a sign-in has since replaced, so nothing is held or said, as the pipeline does. */
  private failed(e: unknown, epoch: number) {
    const f = failure(e);
    const outdated = f.kind === 'ai_auth' && epoch < this.pipeline.authEpoch;
    if (f.waits && !outdated) {
      this.notBefore = this.now() + this.retryMs;
      this.holdWhy = f.error;
    }
    return { ...f, outdated };
  }

  private async makeList(about: About, key: string): Promise<boolean> {
    const s = readSettings(this.handle);
    const asked = s.state === 'none'; // Read again, or never made
    // Why, for the log: source names only, never their texts.
    const why = { reason: !s.list ? 'no list' : asked ? 'asked' : 'changed', changed: s.list ? changedSources(s, about) : [] };
    putList(this.handle, { triedKey: key, state: 'running', error: null, heldKey: null, heldWhy: null }); // a read under way is held by nothing
    const signal = AbortSignal.any([this.ac.signal, (this.listAc = new AbortController()).signal]);
    // Read again pressed during the call leaves the state `none`: the call's end must not write over it.
    const running = eq(skillList.state, 'running');
    // Still to be made only if it was asked for or there is no list; otherwise the hashes and switches decide again.
    const interrupted = () => {
      this.db.update(skillList).set({ state: asked || !readSettings(this.handle).list ? 'none' : 'done' }).where(running).run();
    };
    for (let attempt = 1; ; attempt++) {
      const started = this.now();
      const epoch = this.pipeline.authEpoch;
      this.log.log({ event: 'skill-list-started', ...why });
      try {
        const res = await bounded(this.models, 'skillList', prompts.skillList(about, new Date(started).getFullYear()), SkillListCall, signal, this.timeoutMs);
        if (signal.aborted) return false;
        const d = s.list && listDiff(s.list, res.output.skills);
        const prev: PrevList | null = d && d.added.length + d.gone.length + d.other
          ? { list: s.list!, resumeKey: s.resumeKey, resumeHash: s.resumeHash, linkedinHash: s.linkedinHash, madeAt: s.madeAt?.getTime() ?? null }
          : null;
        this.db.transaction(() => {
          // What the call was given, not the texts as they are now.
          putList(this.handle, {
            listJson: JSON.stringify(res.output.skills), resumeKey: key, resumeHash: hashOf(about.resumeText),
            linkedinHash: hashOf(about.linkedinText), madeAt: new Date(this.now()), error: null, prevJson: prev && JSON.stringify(prev),
          });
          this.db.update(skillList).set({ state: 'done' }).where(running).run();
          // Not owed, and the error stays, so their score stays on screen until the match is in.
          this.db.update(skillMatches).set({ state: 'queued', attempts: 0, queuedAt: new Date(this.now()) })
            .where(and(eq(skillMatches.state, 'failed'), eq(skillMatches.error, LIST_FAILED))).run();
        });
        this.log.log({ event: 'skill-list-done', skills: res.output.skills.length, ms: this.now() - started, costUsd: res.costUsd });
        return false;
      } catch (e) {
        if (signal.aborted) return false;
        const { waits, error, outdated } = this.failed(e, epoch);
        this.log.warn({ event: 'skill-list-failed', attempt, error });
        if (outdated) {
          interrupted();
          return false; // made again at once
        }
        if (waits) {
          putList(this.handle, { error });
          interrupted();
          return true;
        }
        if (attempt === 2) {
          this.db.update(skillList).set({ state: 'failed', error }).where(running).run();
          return false;
        }
        // The second try is a new call: only if one would still be made for this resume.
        if (skillSettings(this.handle).mode !== 'on' || this.pipeline.state().aiPaused || resumeKeyOf(aboutOf(this.handle)) !== key) {
          interrupted();
          return false;
        }
      }
    }
  }

  private async match(jobId: number, about: About, listKey: string | null, list: ListSkill[], edits: SkillEdits, window: number): Promise<boolean> {
    const claimed = this.db.update(skillMatches).set({ state: 'running', attempts: sql`${skillMatches.attempts} + 1` })
      .where(and(eq(skillMatches.jobId, jobId), eq(skillMatches.state, 'queued'))).returning().get()!; // next() just read it queued
    const mine = and(eq(skillMatches.jobId, jobId), eq(skillMatches.state, 'running'), eq(skillMatches.attempts, claimed.attempts));
    const read = newestRead(this.handle, jobId);
    const madeAt = readSettings(this.handle).madeAt?.getTime(); // the list's date: Undo puts an older one back
    const stale = () => {
      const s = readSettings(this.handle);
      return newestRead(this.handle, jobId)?.id !== read?.id || s.madeAt?.getTime() !== madeAt || listWanted(s, aboutOf(this.handle));
    };
    const requeue = { state: 'queued' as const, attempts: 0 }; // the row's error stays: it keeps the score on screen
    const started = this.now();
    const epoch = this.pipeline.authEpoch;
    try {
      const post = readOutput(read);
      if (!read || !post) throw new Error(`No finished read for job ${jobId}`);
      const page = claimed.pageReadId === read.id ? claimed.pageText : null;
      const skills = effectiveSkills(list, edits, { window, year: new Date(started).getFullYear() });
      // Turned-off skills too: the reply then names the one that shows a match, and the rules count it as nothing.
      const names = skills.map((s) => s.name);
      const res = await bounded(this.models, 'skillMatch', prompts.skillMatch(page ?? postText(post), about, names), SkillMatchCall, this.ac.signal, this.timeoutMs);
      if (this.ac.signal.aborted) return false;
      if (stale()) {
        this.db.update(skillMatches).set(requeue).where(mine).run();
        return false;
      }
      const reply = prove(res.output, [about.resumeText ?? '', about.linkedinText ?? ''].join('\n'));
      const ms = this.now() - started;
      const { changes } = this.db.update(skillMatches).set({
        state: 'done', error: null, readRunId: read.id, resumeKey: listKey, source: page === null ? 'summary' : 'page',
        replyJson: JSON.stringify(reply), model: res.model, costUsd: res.costUsd, ms, matchedAt: new Date(this.now()),
      }).where(mine).run();
      if (!changes) return false;
      // Only the text this match was made from: a running re-read may have saved a newer one.
      this.db.update(skillMatches).set({ pageText: null }).where(and(eq(skillMatches.jobId, jobId), eq(skillMatches.pageReadId, read.id))).run();
      const result = skillScore(reply, indexSkills(skills));
      this.log.log({ event: 'skill-match-done', jobId, ms, costUsd: res.costUsd, number: result.score, limit: result.limit?.by ?? null });
      return false;
    } catch (e) {
      if (this.ac.signal.aborted) return false;
      const { waits, error, outdated } = this.failed(e, epoch);
      this.log.warn({ event: 'skill-match-failed', jobId, attempt: claimed.attempts, error });
      const set = stale() ? requeue
        : outdated ? { state: 'queued' as const, attempts: claimed.attempts - 1 }
        : waits ? { state: 'queued' as const, attempts: claimed.attempts - 1, error }
        // No error between two tries: it would show AI's score for a moment.
        : claimed.attempts >= 2 ? { state: 'failed' as const, error, queuedAt: new Date(this.now()) }
        : { state: 'queued' as const };
      this.db.update(skillMatches).set(set).where(mine).run();
      return waits && !outdated;
    }
  }
}
