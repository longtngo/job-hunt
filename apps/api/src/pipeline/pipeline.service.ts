import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { type ClosedReason, copy, ErrorKind, errorMessage, type Look, type MatchOutput, type ParseOutput, type ResearchOutput, type RunKind, type ScoreOutput, type ScreenOutput } from '@jh/shared';
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { applyRuns, jobs, profile, rounds, runs, statusEvents } from '../db/schema';
import { DB } from '../db/tokens';
import type { Enqueuer } from '../jobs/enqueuer';
import { PREREQ } from './prereq';
import { postsCompany, postsOwed } from './posts';
import { storePosts, type StoredPost } from '../jobs/job-posts';
import { aiSame, lookOf, mirror, settle, settleRows, unchecked } from '../jobs/duplicates';
import { carriedCopy, carryIntent, carrySteps, copySkip, dismissedOf, exactCopyOf, isUnfold, matchOutput, newestDone, refreshCovered, researchSinceRead, researchSkip, sameBoardOtherPosting, sinceRead, stoppedByFlag, type RunRow } from '../jobs/jobs.service';
import { readOutput } from '../learning/state';
import type { LinkedinLane } from '../reader/linkedin-lane';
import { ReaderError } from '../reader/page-reader';
import { AiTimeout } from '../ai/tasks';
import { AI_PAUSE } from '../ai/classify';
import { retryAt } from '../ai/reset-time';
import { effectiveText } from '../resumes/current';
import { queueMatch } from '../skills/state';
import { needsLinkedinLane, type MatchPass } from './handlers';

type JobRow = typeof jobs.$inferSelect;
export interface ProfileSnapshot { version: number; prefsJson: string; resumeText: string | null; linkedinText: string | null }
export type Handler = (run: RunRow, ctx: { signal: AbortSignal; profile?: ProfileSnapshot }) => Promise<{ output: unknown; model?: string; closed?: ClosedReason }>;
export type Classify = (err: unknown) => ErrorKind;
/** The LinkedIn lane as the queue sees it; its holds and gap are the one source of truth (I8). */
type LinkedinGate = Pick<LinkedinLane, 'canStart' | 'waitMs' | 'hold' | 'busy'>;

export const PIPELINE_HANDLERS = Symbol('PIPELINE_HANDLERS');
export const PIPELINE_CLASSIFY = Symbol('PIPELINE_CLASSIFY');
export const PIPELINE_LINKEDIN_GATE = Symbol('PIPELINE_LINKEDIN_GATE');

/** Abort reason for a run replaced by a newer run of the same kind. */
export class Superseded extends Error {
  constructor() {
    super('Superseded');
    this.name = 'Superseded';
  }
}

// Research neither waits for nor is cancelled by the quick check (screen): a re-run research proceeds regardless of it. A research
// the check skipped counts as done for the score (prereqState).
const SUPERSEDES: Record<RunKind, RunKind[]> = { read: ['match', 'screen', 'research', 'score', 'posts'], match: [], screen: [], research: ['score', 'posts'], score: [], round: [], posts: [] };
/** An obvious misfit from the screen goes to score instead (complete). */
const NEXT: Partial<Record<RunKind, RunKind>> = { read: 'match', screen: 'research', research: 'score' }; // match is absent: complete() decides its next step (flag or screen)
// linkedin_login fails just that post and never pauses the rest: the read reports the wall to the LinkedIn integration,
// whose state then asks the user to log in again in the app's browser (Integrations).
const HARD_FAIL: ErrorKind[] = ['needs_login', 'linkedin_login', 'removed', 'too_little_text', 'chrome_locked', 'site_blocked'];
/** Ruling R7: failures that show the AI call ran (it timed out, or failed some way we cannot name). Every other kind keeps probe mode. */
const ENDS_PROBE: ErrorKind[] = ['ai_timeout', 'unknown'];
const MAX_AI = 2;
const MAX_ATTEMPTS = 2;
const TICK_MS = 250;

/** The looks of each running match, in memory only, so the page shows the verdicts as they arrive. An entry belongs to one claim (the
 * handler's signal): a stale claim's late update or drop leaves a re-claim's entry. */
export class MatchProgress {
  private readonly runs = new Map<number, { claim: AbortSignal; looks: Look[] }>();

  get(runId: number): Look[] | undefined {
    return this.runs.get(runId)?.looks;
  }

  /** Once per claim, before judging. */
  set(runId: number, claim: AbortSignal, looks: Look[]): void {
    this.runs.set(runId, { claim, looks });
  }

  update(runId: number, claim: AbortSignal, looks: Look[]): void {
    if (this.runs.get(runId)?.claim === claim) this.set(runId, claim, looks);
  }

  drop(runId: number, claim: AbortSignal): void {
    if (this.runs.get(runId)?.claim === claim) this.runs.delete(runId);
  }
}

@Injectable()
export class PipelineService implements Enqueuer {
  private readonly log = new Logger('pipeline');
  private aiPaused?: { kind: ErrorKind; message: string };
  /** When a usage-limit pause may be lifted by itself (backlog 237): only `ai_quota` sets it, and every other pause clears it. */
  private aiRetryAt?: number;
  private inFlightAi = 0;
  private headlessBusy = false;
  /** Posts searches are the slowest and least urgent AI work: one at a time, so the other slot stays for the chain. */
  private postsInFlight = 0;
  private readonly controllers = new Map<number, AbortController>();
  private scoreDone: ((jobId: number, score: number | null) => void)[] = [];
  private runEnded: ((jobId: number) => void)[] = [];
  private aiResumed: (() => void)[] = [];
  private dupMove: ((jobId: number, runId: number) => void)[] = [];
  private carried: ((jobId: number) => void)[] = [];
  private readClosed: ((jobId: number, reason: ClosedReason) => boolean)[] = [];
  private timer?: NodeJS.Timeout;
  /** I16 probe: after start/resume one claim ('waiting') goes alone until it settles (its controller marks it). */
  private probe: 'waiting' | AbortController | null = null;
  private running = false;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(PIPELINE_HANDLERS) private readonly handlers: Record<RunKind, Handler>,
    @Inject(PIPELINE_CLASSIFY) private readonly classify: Classify,
    @Inject(PIPELINE_LINKEDIN_GATE) private readonly gate: LinkedinGate,
    @Optional() @Inject(MatchProgress) private readonly matchProgress = new MatchProgress(),
  ) {}

  progress(runId: number): Look[] | undefined {
    return this.matchProgress.get(runId);
  }

  private get db() {
    return this.handle.db;
  }

  /** Runs inside the score completion transaction. */
  onScoreDone(fn: (jobId: number, score: number | null) => void): void {
    this.scoreDone.push(fn);
  }

  /** Runs after the commit, whatever way a run of the job ended (or was put back in the queue), and after an archive or a restore. */
  onRunEnded(fn: (jobId: number) => void): void {
    this.runEnded.push(fn);
  }

  /** Runs at each Resume (the person's, or by itself after a usage limit) and each sign-in, once any pause is over; also with none, since the skills worker has a hold of its own. */
  onAiResumed(fn: () => void): void {
    this.aiResumed.push(fn);
  }

  /** A microtask: the caller's transaction is over by then. */
  private ended(jobId: number): void {
    queueMicrotask(() => {
      for (const fn of this.runEnded) fn(jobId);
    });
  }

  /** Runs inside the match completion transaction. */
  onDupMove(fn: (jobId: number, runId: number) => void): void {
    this.dupMove.push(fn);
  }

  /** Runs inside the match completion transaction. */
  onCarried(fn: (jobId: number) => void): void {
    this.carried.push(fn);
  }

  /** Runs inside the read completion transaction. */
  onReadClosed(fn: (jobId: number, reason: ClosedReason) => boolean): void {
    this.readClosed.push(fn);
  }

  latest(jobId: number, kind: RunKind): RunRow | undefined {
    return this.db.select().from(runs).where(and(eq(runs.jobId, jobId), eq(runs.kind, kind))).orderBy(desc(runs.id)).limit(1).get();
  }

  private jobRuns(jobId: number): RunRow[] {
    return this.db.select().from(runs).where(eq(runs.jobId, jobId)).orderBy(asc(runs.id)).all();
  }

  /** A prerequisite's state as the queue sees it: a research the quick check skipped, or whose failed refresh is covered by the research
   * since the read (I12), is done, whatever its newest run did. */
  private prereqState(jobId: number, kind: RunKind): string | undefined {
    if (kind === 'research') {
      const rs = this.jobRuns(jobId);
      if (researchSkip(rs) || refreshCovered(rs)) return 'done';
    }
    return this.latest(jobId, kind)?.state;
  }

  /** Synchronous; safe inside an outer transaction (better-sqlite3 nests it as a savepoint). */
  enqueue(jobId: number, kind: RunKind, roundId?: number, intent?: 'refresh' | 'resume'): number {
    const superseded: number[] = [];
    const id = this.db.transaction(() => {
      const supersede = (k: RunKind, round: number | null) => {
        const ids = this.db
          .update(runs)
          .set({ state: 'superseded', finishedAt: new Date() })
          .where(and(
            eq(runs.jobId, jobId), eq(runs.kind, k), inArray(runs.state, ['queued', 'running']),
            round === null ? isNull(runs.roundId) : eq(runs.roundId, round),
          ))
          .returning({ id: runs.id })
          .all();
        superseded.push(...ids.map((r) => r.id));
      };
      supersede(kind, roundId ?? null);
      for (const k of SUPERSEDES[kind]) supersede(k, null);
      return this.db
        .insert(runs)
        .values({ jobId, kind, roundId: roundId ?? null, intent: intent ?? null, state: 'queued', attempts: 0, createdAt: new Date() })
        .returning({ id: runs.id })
        .get().id;
    });
    // Abort and claim only after the caller's transaction committed: a rolled-back supersede must not abort a live run.
    queueMicrotask(() => {
      for (const sid of superseded) {
        if (this.db.select({ s: runs.state }).from(runs).where(eq(runs.id, sid)).get()?.s === 'superseded') {
          this.controllers.get(sid)?.abort(new Superseded());
        }
      }
      this.tickSoon();
    });
    return id;
  }

  /** Restore: re-enqueue what archive cut. Only archive leaves a kind's newest run superseded (a re-run supersedes older ones), so
   * that is the cut step; the pipeline chain carries on from the earliest one, and each round whose newest run was cut runs again.
   * The exception is a research the quick check skipped: its newest run was superseded by a re-read, so it is no cut step. */
  resumeJob(jobId: number): void {
    this.ended(jobId);
    // A moved copy (its newest event carries dup_run) or a closed post (closed_json) resumes no pipeline kind; a round still does.
    const newest = this.db.select({ dupRun: statusEvents.dupRun, closedJson: statusEvents.closedJson }).from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(1).get();
    if (newest?.dupRun == null && newest?.closedJson == null) this.resumePipeline(jobId);
    const roundRuns = this.db.select().from(runs).where(and(eq(runs.jobId, jobId), eq(runs.kind, 'round'))).orderBy(desc(runs.id)).all();
    for (const rid of new Set(roundRuns.map((r) => r.roundId))) {
      if (rid !== null && roundRuns.find((r) => r.roundId === rid)?.state === 'superseded') this.enqueue(jobId, 'round', rid);
    }
  }

  private resumePipeline(jobId: number): void {
    const rs = this.jobRuns(jobId);
    const skipped = researchSkip(rs);
    const cut = (['read', 'match', 'screen', 'research', 'score'] as const).find((k) => !(k === 'research' && skipped) && this.latest(jobId, k)?.state === 'superseded');
    const intent = cut ? (this.latest(jobId, cut)?.intent ?? undefined) : undefined;
    // A cut refresh resumes as a refresh (I8), a cut 'resume' match (only on rows stored before backlog 200) as one.
    if (cut) this.enqueue(jobId, cut, undefined, intent);
    const job = this.db.select().from(jobs).where(eq(jobs.id, jobId)).get();
    // A cut posts run runs again. Not when a read or research is re-queued (that research queues its own), nor when a re-read superseded
    // it (older than the read now done), nor on a stopped copy. Before the carry-on below, whose research would supersede it.
    const posts = this.latest(jobId, 'posts');
    const done = newestDone(rs, 'read');
    if (posts?.state === 'superseded' && done && posts.id > done.id && cut !== 'read' && cut !== 'research' && job && !stoppedByFlag(job)) this.enqueue(jobId, 'posts');
    // A carried-on copy also gets its missing carry-on (carrySteps) when the re-queued step will not carry the chain on itself: a screen
    // queues nothing after a research since the read, and a Check again (a plain match) nothing once a screen exists since the read,
    // else a screen that does the same.
    const screen = sinceRead(rs, 'screen', true);
    const plainMatch = cut === 'match' && intent !== 'resume';
    const stalls = ((cut === 'screen' || plainMatch) && researchSinceRead(rs)) || (plainMatch && !!screen && screen.state !== 'superseded');
    if (stalls && job && carriedCopy(job)) for (const k of carrySteps(this.jobRuns(jobId)) ?? []) if (k !== cut) this.enqueue(jobId, k, undefined, carryIntent(rs, k));
  }

  /** Archive: supersede every queued or running run of the job, abort the live ones, enqueue nothing (restore resumes them). */
  cancelJob(jobId: number): void {
    this.ended(jobId);
    const ids = this.db
      .update(runs)
      .set({ state: 'superseded', finishedAt: new Date() })
      .where(and(eq(runs.jobId, jobId), inArray(runs.state, ['queued', 'running'])))
      .returning({ id: runs.id })
      .all()
      .map((r) => r.id);
    queueMicrotask(() => {
      for (const sid of ids) {
        if (this.db.select({ s: runs.state }).from(runs).where(eq(runs.id, sid)).get()?.s === 'superseded') {
          this.controllers.get(sid)?.abort(new Superseded());
        }
      }
      this.tick();
    });
  }

  start(): void {
    this.db.transaction((tx) => {
      tx.update(runs).set({ state: 'queued' }).where(and(eq(runs.state, 'running'), lt(runs.attempts, MAX_ATTEMPTS))).run();
      const failed = tx.update(runs)
        .set({ state: 'failed', errorKind: 'interrupted', error: errorMessage('interrupted'), finishedAt: new Date() })
        .where(and(eq(runs.state, 'running'), gte(runs.attempts, MAX_ATTEMPTS)))
        .returning({ jobId: runs.jobId, kind: runs.kind })
        .all();
      for (const run of failed) {
        this.requeueCutScore(run);
        this.ended(run.jobId);
      }
    });
    this.running = true;
    this.probe = 'waiting';
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
    this.tick();
  }

  /** Stops claiming and aborts in-flight calls; their settles are ignored, so their rows stay for the boot rule. */
  stop(): void {
    this.running = false;
    clearInterval(this.timer);
    for (const c of this.controllers.values()) c.abort(new Error('Pipeline stopped'));
  }

  /** Counts sign-ins. An AI call that started before a sign-in and fails with ai_auth after it failed with the old login, so it must not pause the app again. */
  authEpoch = 0;

  /** `startedEpoch` is `authEpoch` when the failing call began; omit it where there is no call to date. */
  pauseAi(kind: ErrorKind, message: string, startedEpoch?: number): void {
    if (kind === 'ai_auth' && startedEpoch !== undefined && startedEpoch < this.authEpoch) return;
    this.log.log(`ai paused: ${kind}`);
    this.aiPaused = { kind, message };
    // Only the usage limit names a clock it resets at. Every other pause waits for the user, so it carries no retry time.
    this.aiRetryAt = kind === 'ai_quota' ? retryAt(message, Date.now()) : undefined;
  }
  resumeAi(opts?: { signedIn?: boolean }): void {
    // Before the early return: a sign-in while nothing is paused still outdates every call already in flight.
    if (opts?.signedIn) this.authEpoch++;
    queueMicrotask(() => {
      for (const fn of this.aiResumed) fn();
    });
    if (!this.aiPaused) return;
    this.log.log('ai resumed');
    this.aiPaused = undefined;
    this.aiRetryAt = undefined;
    this.probe = 'waiting';
    this.tick();
  }

  state(): { aiPaused?: { kind: ErrorKind; message: string }; inFlightAi: number } {
    return { ...(this.aiPaused && { aiPaused: this.aiPaused }), inFlightAi: this.inFlightAi };
  }

  /** A run is queued and Claude is not paused: it is being claimed, or waits out a LinkedIn pacing gap (the shell stays awake for it). */
  hasQueued(): boolean {
    return !this.aiPaused && !!this.db.select({ id: runs.id }).from(runs).where(eq(runs.state, 'queued')).get();
  }

  /** A queued run waits for the LinkedIn lane and Claude is not paused, so it will be claimed: the still-open check yields to it. */
  linkedinReadQueued(): boolean {
    return !this.aiPaused && this.db.select().from(runs).where(eq(runs.state, 'queued')).all()
      .some((r) => this.laneOf(r, this.roundOf(r)?.peopleJson ?? null) === 'linkedin');
  }

  /** Why a queued run is not being claimed, in the card's words (Ruling R2); undefined when nothing user-visible blocks it. */
  waiting(run: RunRow): string | undefined {
    if (run.state !== 'queued') return undefined;
    if (this.aiPaused) return copy.waiting.claudePaused;
    if (this.laneOf(run, this.roundOf(run)?.peopleJson ?? null) !== 'linkedin') return undefined;
    const ms = this.gate.waitMs(Date.now());
    if (ms > 0) return copy.waiting.linkedinPacing(Math.ceil(ms / 60_000));
    return this.gate.busy ? copy.waiting.linkedinBusy : undefined;
  }

  /** Another queued or running run of the job: it may still lead to a prerequisite that has no run yet (a screen to research). A posts
   * run leads nowhere, and counting it would leave it and a score each waiting for the other. */
  private otherLive(run: RunRow): boolean {
    return !!this.db.select({ id: runs.id }).from(runs)
      .where(and(eq(runs.jobId, run.jobId), ne(runs.id, run.id), ne(runs.kind, 'posts'), inArray(runs.state, ['queued', 'running'])))
      .get();
  }

  private tickPending = false;
  /** One tick for all the enqueues of this turn: each tick reads every queued run, so a tick per enqueue made a batch of n links
   * cost n x n reads. The tick runs after the aborts of the enqueues already queued, as a tick per enqueue would. */
  private tickSoon(): void {
    if (this.tickPending) return;
    this.tickPending = true;
    queueMicrotask(() => {
      this.tickPending = false;
      this.tick();
    });
  }

  /** Claims every queued run whose gates hold, oldest first, posts searches after everything else (in probe mode a posts run is the
   * probe only when nothing else is claimable). */
  tick(): void {
    if (!this.running) return;
    // A usage limit that has reset lifts the pause by itself (backlog 237). resumeAi ticks again, and is already in probe mode: one
    // call alone, so a limit that still holds pauses again. No timer of its own: the 250 ms tick runs anyway, and a wall-clock
    // compare survives a computer that slept.
    if (this.aiPaused && this.aiRetryAt !== undefined && this.aiRetryAt <= Date.now()) {
      this.log.log('ai resumed by itself at the usage-limit reset');
      return this.resumeAi();
    }
    for (const r of this.db.select().from(runs).where(eq(runs.state, 'queued')).orderBy(sql`${runs.kind} = 'posts'`, runs.id).all()) {
      const kind = r.kind as RunKind;
      // One posts run in flight: the rest wait here, before any prerequisite read (a tick reads every queued run, so with 300 queued
      // posts runs the reads cost ~39 ms a tick). Accepted: a waiting posts run whose prerequisite failed is marked blocked only once
      // the in-flight one has ended. Claim raises postsInFlight, so the runs after the claimed one skip here too.
      if (kind === 'posts' && this.postsInFlight > 0) continue;
      const states = PREREQ[kind].map((k) => [k, this.prereqState(r.jobId, k)] as const);
      // A failed prerequisite blocks at once; one that never ran (or archive cut it) blocks once nothing of the job is live to lead to
      // it, so no run waits forever.
      const failed = states.find(([, st]) => st === 'failed');
      const notRun = failed ? undefined : states.find(([, st]) => st === undefined || st === 'superseded');
      const blocker = failed ?? (notRun && !this.otherLive(r) ? notRun : undefined);
      if (blocker) {
        const ctx = { prerequisite: blocker[0], ...(blocker === notRun && { notRun: true }) };
        this.db.update(runs)
          .set({ state: 'failed', errorKind: 'blocked', error: errorMessage('blocked', ctx), finishedAt: new Date() })
          .where(and(eq(runs.id, r.id), eq(runs.state, 'queued')))
          .run();
        this.ended(r.jobId);
        continue;
      }
      if (this.inFlightAi >= MAX_AI || this.aiPaused || this.probe instanceof AbortController) continue;
      if (!PREREQ[kind].every((k) => this.prereqState(r.jobId, k) === 'done')) continue;
      const round = this.roundOf(r);
      if (kind === 'round' && !round) continue;
      const lane = this.laneOf(r, round?.peopleJson ?? null);
      // canStart covers every holder (another lane run) and the pacing gap.
      if (lane === 'linkedin' && !this.gate.canStart(Date.now())) continue;
      // ponytail: every read holds the headless lane, pasted-text reads included (design: "read → its page lane free").
      if (lane === 'headless' && this.headlessBusy) continue;
      this.claim(r, lane);
    }
  }

  private roundOf(run: RunRow) {
    return run.roundId === null ? undefined : this.db.select().from(rounds).where(eq(rounds.id, run.roundId)).get();
  }

  private laneOf(run: RunRow, peopleJson: string | null): 'headless' | 'linkedin' | null {
    const job = this.db.select().from(jobs).where(eq(jobs.id, run.jobId)).get() as JobRow;
    return needsLinkedinLane(run, job, peopleJson) ? 'linkedin' : run.kind === 'read' ? 'headless' : null;
  }

  private claim(queued: RunRow, lane: 'headless' | 'linkedin' | null): void {
    const claimed = this.db.transaction((tx) => {
      const snap: ProfileSnapshot | undefined = queued.kind === 'score' || queued.kind === 'screen'
        ? tx.select({ version: profile.version, prefsJson: profile.prefsJson, resumeText: profile.resumeText, linkedinText: profile.linkedinText })
          .from(profile).where(eq(profile.id, 1)).get()
        : undefined;
      if (snap) snap.resumeText = effectiveText(this.handle).text; // the resume applications get, read inside this claim
      const run = tx.update(runs)
        .set({ state: 'running', attempts: queued.attempts + 1, startedAt: new Date(), ...(snap && { profileVersion: snap.version }) })
        .where(and(eq(runs.id, queued.id), eq(runs.state, 'queued')))
        .returning()
        .get();
      return run && { run, snap };
    });
    if (!claimed) return;
    const { run, snap } = claimed;
    const epoch = this.authEpoch;
    const ctl = new AbortController();
    this.controllers.set(run.id, ctl);
    if (this.probe === 'waiting') this.probe = ctl;
    this.inFlightAi++;
    if (run.kind === 'posts') this.postsInFlight++;
    if (lane === 'headless') this.headlessBusy = true;
    const releaseLinkedin = lane === 'linkedin' ? this.gate.hold(`run ${run.id}`) : undefined;
    /** `fn` reports whether the call settled a current row in a way that ends probe mode (Rulings R6, R7). */
    const settle = (fn: () => boolean) => {
      // The AI slot and lane are released only when the call itself settles, superseded or not (I13).
      this.inFlightAi--;
      if (run.kind === 'posts') this.postsInFlight--;
      if (lane === 'headless') this.headlessBusy = false;
      releaseLinkedin?.();
      // A stale call (same-instance stop/start) must not drop the re-claimed call's controller or end its probe.
      if (this.controllers.get(run.id) === ctl) this.controllers.delete(run.id);
      if (!this.running) return;
      let reachedAi = false;
      try {
        reachedAi = fn();
      } catch (e) {
        this.log.error(`run ${run.id} settle failed: ${String(e)}`);
      }
      this.ended(run.jobId);
      // Pause kinds, reader kinds raised before the AI call and superseded calls never showed the AI works: the next claim probes again.
      if (this.probe === ctl) this.probe = reachedAi ? null : 'waiting';
      this.tick();
    };
    Promise.resolve()
      .then(() => this.handlers[run.kind as RunKind](run, { signal: ctl.signal, ...(snap && { profile: snap }) }))
      .then(
        (res) => settle(() => {
          try {
            return this.complete(run, res);
          } catch (e) {
            // The completion txn rolled back (hook or serialisation threw): the row is still running, so fail it normally.
            this.log.error(`run ${run.id} completion failed: ${String(e)}`);
            return this.fail(run, e, epoch);
          }
        }),
        (err) => settle(() => this.fail(run, err, epoch)),
      );
  }

  /** Every exact-copy flag goes through here: it writes `duplicate_of` and queues a `match` that judges exactly that original (a
   * live screen is not restarted; the enqueue supersedes a live match). A hand-added job is never judged. */
  flagExact(tx: Pick<DbHandle['db'], 'update'>, jobId: number, original: number): void {
    const j = tx.update(jobs).set({ duplicateOf: original }).where(eq(jobs.id, jobId)).returning({ byHand: jobs.byHand }).get();
    if (j && !j.byHand) this.enqueue(jobId, 'match');
  }

  /** A match's stored output, its flag and the looks still to ask about: all from the one `settle`. */
  private settleMatch(me: JobRow, { looks, checked, capped }: MatchPass) {
    const dismissed = dismissedOf(me);
    const rows = settleRows(this.db, me.id);
    // A look may have folded under a job this one differs from since the run listed it: it is closed to the answer like a dismissed one.
    const skip = copySkip(this.db, me);
    const gone = looks.length ? this.db.select().from(jobs).where(inArray(jobs.id, looks.map((l) => l.id))).all().filter(skip).map((o) => o.id) : [];
    rows.flaggingMe.push(...gone);
    const { flag, asked } = settle(looks, { dismissed, ...rows, held: me.duplicateOf, aiMoved: false });
    const failed = flag ? flag.via !== 'post' && flag.verdict === null : unchecked(looks, [...dismissed, ...rows.flaggingMe]);
    const output: MatchOutput = { ...mirror(flag), checked, failed, looks, ...(capped && { capped }) };
    return { flag, asked, failed, output };
  }

  /** True when the row was still current and is now done after a real AI call: a handler that made none (an output-less score, a
   * research with no client) returns no model; a reused research run still makes the pay call, so it has one. */
  private complete(run: RunRow, res: { output: unknown; model?: string; closed?: ClosedReason }): boolean {
    return this.db.transaction((tx) => {
      const me = tx.select().from(jobs).where(eq(jobs.id, run.jobId)).get()!;
      const match = run.kind === 'match' ? this.settleMatch(me, res.output as MatchPass) : undefined;
      const { changes } = tx.update(runs)
        .set({ state: 'done', outputJson: JSON.stringify(match?.output ?? res.output), model: res.model ?? null, finishedAt: new Date() })
        .where(this.current(run))
        .run();
      if (changes === 0) return false; // superseded: discard (I14)
      if (run.kind === 'posts') storePosts(tx, run.jobId, (res.output as { posts: StoredPost[] }).posts, new Date());
      // The post was closed when it was read: the job is put aside, and nothing more is spent on it.
      if (run.kind === 'read' && res.closed && this.readClosed.some((fn) => fn(run.jobId, res.closed!))) return res.model !== undefined;
      let next = NEXT[run.kind as RunKind];
      if (run.kind === 'read') {
        // The same role already on the board: stop before any AI is spent on this copy ("Not a duplicate" carries it on).
        const original = this.sameRole(run.jobId, res.output as ParseOutput, []);
        // A flag the judge set stays (a re-read must not unblock a copy of an applied job when the judge then fails); the exact check
        // may name another job, and "Not the same job" still dismisses it. A flag the exact check set is the exact check's to clear.
        // It clears only when a judge run newer than the one that set it checked that job and did not say same (a row without looks: and failed none):
        // a failed or empty re-judge, however many in a row, says nothing about it.
        const matches = this.jobRuns(run.jobId).filter((r) => r.kind === 'match' && r.state === 'done');
        const setter = me.duplicateOf === null ? undefined : matches.filter((r) => {
          const l = lookOf(matchOutput(r), me.duplicateOf);
          return !!l && aiSame(l);
        }).at(-1);
        const cleared = !!setter && matches.some((r) => {
          const o = matchOutput(r);
          if (!(r.id > setter.id && !!o && !(o.failed && !o.looks) && o.checked.includes(me.duplicateOf!))) return false;
          const l = lookOf(o, me.duplicateOf);
          return !l || !aiSame(l);
        });
        // A finished copy keeps the job the user said it is a copy of.
        const flag = original ?? (me.status === 'done' || (setter && !cleared) ? me.duplicateOf : null);
        if (original !== undefined) this.flagExact(tx, run.jobId, original);
        else if (flag !== me.duplicateOf) tx.update(jobs).set({ duplicateOf: flag }).where(eq(jobs.id, run.jobId)).run(); // the exact check's flag cleared
        if (stoppedByFlag({ ...me, duplicateOf: flag })) next = undefined; // Apply anyway keeps the flag but never stops
        else if (me.byHand || me.applyAgainAt !== null) next = 'screen'; // a hand-added job is never judged
      }
      if (match) {
        const { flag } = match;
        const fid = flag?.id ?? null;
        // Only a waiting copy's flag (status initialized) follows the looks. Past that a match may set a first flag but never moves or
        // clears one: a moved copy's Done event pairs with it, and only the user's answers change either. Apply anyway writes none.
        if ((me.status === 'initialized' || me.duplicateOf === null) && me.applyAgainAt === null && fid !== me.duplicateOf) tx.update(jobs).set({ duplicateOf: fid }).where(eq(jobs.id, run.jobId)).run();
        const after = tx.select().from(jobs).where(eq(jobs.id, run.jobId)).get()!;
        const rs = this.jobRuns(run.jobId);
        // Queues nothing: a Done job, one this match just flagged, one stopped by its flag. With no step since the read the chain starts
        // at the screen (a re-read of an Inbox job scores it again). Otherwise only a job still being checked goes on, from its missing
        // step (carrySteps), or to the Inbox when every step ran.
        const since = (['screen', 'research', 'score'] as const).some((k) => {
          const r = sinceRead(rs, k, true);
          return !!r && r.state !== 'superseded';
        });
        const flagged = after.duplicateOf !== null && after.duplicateOf !== me.duplicateOf;
        if (after.status === 'done' || flagged || stoppedByFlag(after)) next = undefined;
        else if (!since) next = 'screen';
        else if (after.status !== 'initialized') next = undefined;
        else {
          next = undefined;
          if (postsOwed(rs)) this.enqueue(run.jobId, 'posts'); // as JobsService.carryOn
          const steps = carrySteps(rs);
          if (steps === null) for (const fn of this.carried) fn(run.jobId);
          else for (const k of steps) this.enqueue(run.jobId, k, undefined, carryIntent(rs, k));
        }
        this.log.log({ event: 'match-done', jobId: run.jobId, runId: run.id, flag: fid, asked: match.asked.map((l) => l.id), failed: match.failed, ms: run.startedAt ? Date.now() - run.startedAt.getTime() : null });
        // A copy the judge is sure of moves to Done in this transaction (I1, I2, I3, I9); every condition is read here, with the move.
        const auto = tx.select({ on: profile.dupAutoOn, min: profile.dupAutoMin }).from(profile).where(eq(profile.id, 1)).get();
        const other = flag && tx.select().from(jobs).where(eq(jobs.id, flag.id)).get();
        // The AI moves a copy by itself only at `min` confidence, a known post too: one under the line still waits (backlog 85). A job the
        // user took out with "Different job" (it has its unfold event) it never moves again (backlog 289).
        if (auto?.on && flag && aiSame(flag) && flag.confidence !== undefined && flag.confidence >= auto.min && after.duplicateOf === flag.id
          && other && !sameBoardOtherPosting(after.url, other.url)
          && after.status === 'initialized' && after.archivedAt === null && !after.byHand && after.applyAgainAt === null
          && !tx.select({ id: applyRuns.id }).from(applyRuns).where(and(eq(applyRuns.jobId, run.jobId), eq(applyRuns.state, 'confirm'))).get() // maybe applied: the user's to settle
          && !tx.select().from(statusEvents).where(eq(statusEvents.jobId, run.jobId)).all().some(isUnfold)) {
          // `next` is already undefined here: the flag stops the copy (no applyAgainAt), so nothing is queued after the cancel.
          for (const fn of this.dupMove) fn(run.jobId, run.id);
        }
      }
      if (run.kind === 'research' && (res.output as ResearchOutput | null)?.client) {
        // An aggregator post's client may be known only now: the same check, keyed with this research. A flag already set stays.
        const rs = this.jobRuns(run.jobId);
        const post = readOutput(newestDone(rs, 'read'));
        // A match row stored before `looks` put the flag alone on its card: the jobs there then are not asked about after it (backlog 200).
        const asked = sinceRead(rs, 'match');
        const said = matchOutput(asked);
        const original = post ? this.sameRole(run.jobId, post, rs, said && !said.looks ? asked!.createdAt : undefined) : undefined;
        if (original !== undefined) {
          if (me.duplicateOf === null) {
            this.flagExact(tx, run.jobId, original); // queues its review before the side-path guard clears `next`
            if (me.applyAgainAt === null) next = undefined; // Apply anyway keeps the flag but never stops
          }
        }
      }
      if (run.kind === 'screen') {
        // Research the user asked for while the check ran carries on to the score itself; an obvious misfit skips research.
        if (researchSinceRead(this.jobRuns(run.jobId))) next = undefined;
        else if ((res.output as ScreenOutput | null)?.obviousMisfit === true) next = 'score';
      }
      // The side-path guard: a screen, research or score that finishes on a stopped copy queues nothing.
      if ((run.kind === 'screen' || run.kind === 'research' || run.kind === 'score') && stoppedByFlag(tx.select().from(jobs).where(eq(jobs.id, run.jobId)).get()!)) next = undefined;
      if (next && run.kind === 'screen') this.startMatch(run.jobId);
      if (next) this.enqueue(run.jobId, next);
      if (run.kind === 'research') {
        // Other posts of the opening, beside the score (never before it): for the company the research or the post names. Not for a
        // copy the flag stops, the one just set above included.
        const post = readOutput(newestDone(this.jobRuns(run.jobId), 'read'));
        if (post && postsCompany((res.output as ResearchOutput | null)?.client, post) !== null
          && !stoppedByFlag(tx.select().from(jobs).where(eq(jobs.id, run.jobId)).get()!)) this.enqueue(run.jobId, 'posts');
      }
      if (run.kind === 'score') {
        const score = (res.output as ScoreOutput | null)?.score ?? null; // this run's own score: null for an output-less run
        for (const fn of this.scoreDone) fn(run.jobId, score);
      }
      return res.model !== undefined;
    });
  }

  /** The skill match runs beside the rest of the chain, so most scores find it ready. It must never fail the check. */
  private startMatch(jobId: number): void {
    try {
      queueMatch(this.handle, jobId, Date.now());
    } catch (e) {
      this.log.warn({ event: 'skill-match-failed', jobId, error: String(e) });
    }
  }

  /** The read's (and research's) exact check: only a job not in the Inbox yet (initialized) is checked (exactCopyOf). `rs`: this job's
   * runs its key sees (none at the read; at research, the client it found). */
  private sameRole(jobId: number, post: ParseOutput, rs: RunRow[], addedAfter?: Date): number | undefined {
    const me = this.db.select().from(jobs).where(eq(jobs.id, jobId)).get();
    if (me?.status !== 'initialized') return undefined;
    return exactCopyOf(this.db, me, post, rs, (id) => this.jobRuns(id), this.log, addedAfter);
  }

  /** The row is still running THIS attempt: not superseded, not re-claimed after a stop/start (I14). */
  private current(run: RunRow) {
    return and(eq(runs.id, run.id), eq(runs.state, 'running'), eq(runs.attempts, run.attempts));
  }

  /** I14: a research that failed for good while a refresh covers it re-queues the score the refresh cut (fail() and the boot rule). */
  private requeueCutScore(run: Pick<RunRow, 'jobId' | 'kind'>): void {
    if (run.kind === 'research' && refreshCovered(this.jobRuns(run.jobId)) && this.latest(run.jobId, 'score')?.state === 'superseded') {
      this.enqueue(run.jobId, 'score');
    }
  }

  /** True only for a current row that failed with a kind in ENDS_PROBE (Ruling R7), or after a reader error the AI itself raised. */
  private fail(run: RunRow, err: unknown, epoch: number): boolean {
    // A superseded row is already protected by the guarded writes below (I14).
    let kind: ErrorKind;
    try {
      kind = this.classify(err);
    } catch {
      kind = 'unknown';
    }
    const message = err instanceof Error ? err.message : String(err);
    // Line 1 is what the card shows (Ruling R4); the stack (or raw value) follows for the detail panel.
    const ctx = err instanceof ReaderError ? err.ctx : err instanceof AiTimeout ? { message, minutes: err.ms / 60_000 } : { message };
    const error = `${errorMessage(kind, ctx)}\n${err instanceof Error ? (err.stack ?? message) : message}`;
    const write = (set: Partial<RunRow>) => this.db.update(runs).set(set).where(this.current(run)).run().changes > 0;
    if (AI_PAUSE.includes(kind)) {
      if (write({ state: 'queued', attempts: run.attempts - 1 })) this.pauseAi(kind, message, epoch);
      return false;
    }
    const written = HARD_FAIL.includes(kind) || run.attempts >= MAX_ATTEMPTS
      ? this.db.transaction(() => {
        const failed = write({ state: 'failed', errorKind: kind, error, finishedAt: new Date() });
        if (failed) this.requeueCutScore(run);
        return failed;
      })
      : write({ state: 'queued', errorKind: kind, error });
    return written && (ENDS_PROBE.includes(kind) || (err instanceof ReaderError && err.reachedAi));
  }
}
