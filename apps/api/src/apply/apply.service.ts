// The apply queue and its one browser slot (design §4 One browser slot, Queue, Stopped form, restart, I4-I9, I18).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { basename, extname, join } from 'node:path';
import { BadRequestException, ConflictException, HttpException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  APPLY_OPEN_STATES, APPLY_SLOT_STATES, companyKey, needsYouOf, noUsableApply,
  type AnswerInput, type ApplyData, type ApplyDetails, type EnabledResult, type ApplyFrame, type ApplyReason, type ApplyReviewAt, type ApplyRunDetail, type ApplyRunView, type ApplyState, type ApplyStop, type ApplyTurn, type JobSummary, type RunStep, type ViewInput,
type ReviewInfo,
} from '@jh/shared';
import { and, asc, eq, gte, inArray, isNotNull, max, min, or, sql } from 'drizzle-orm';
import type { BrowserContext, CDPSession, Cookie, Page } from 'playwright';
import type { z } from 'zod';
import type { Models } from '../ai/models';
import type { Config } from '../config';
import type { DbHandle } from '../db/db';
import { applyRuns, jobs, mcpServers, profile, type RunJson } from '../db/schema';
import { EMPTY, safeArrayLength, safeExtract, storedRun, storedSteps } from '../stored-json';
import { DB } from '../db/tokens';
import { applyRecordOf, CLOCK, inInbox, JobsService } from '../jobs/jobs.service';
import { appliedOf } from '../jobs/applied';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { ProfileService, storedApply } from '../profile/profile.service';
import { Changes, startScreencast } from '../reader/live-view';
import type { LinkedinBrowser } from '../reader/linkedin-browser';
import { prefixedInclude, reportsConfig } from '../ai-tools/reports-config';
import { APPLY_BROWSER, APPLY_GATE, APPLY_PROFILE, dropSessions } from './apply-browser';
import { clearUnsent } from './cleanup';
import type { Gate } from './gate';
import { ApplyRunner, AttachError, type RunHost, type RunnerOpts } from './runner';
import { SavedAnswers, savedKey } from './saved-answers';

export const APPLY_OPTS = Symbol('APPLY_OPTS');
const OFF = 'Apply for me is off. Turn it on in Settings, Labs.';
const NO_BASICS = 'Confirm your application details first.';
const LEFT_INBOX = 'The job is no longer in the Inbox.';
const HAS_RUN = 'This job already has a run.';
const COPY_APPLIED = 'You already applied to a copy of this job.';
const COPY_PENDING = 'A copy may have been sent. Answer that one first.';
/** Closed runs whose page may be opened again. Named one by one: a reason added later is refused until it is listed. */
const REOPENABLE: ReadonlySet<string> = new Set<ApplyReason>(['timed-out', 'closed-by-you', 'crash', 'restart', 'browser', 'not-sent', 'removed', 'job-moved', 'by-you', 'no-apply', 'unreachable', 'needs-file']);
/** A browser chore that has not settled in 60 s (above the 37 s worst measured) is abandoned and the browser force-closed. */
const CHORE_MS = 60_000;
/** Longest a timed-out close keeps `armed` (health busy): a close measures 19-27 ms, seconds on a slow site. */
const CLOSE_SETTLE_CAP_MS = 60_000;
/** What the service drives; a spec passes a fake through `runner` so no Chrome starts. */
export type Runner = Pick<ApplyRunner, 'run' | 'stop' | 'close' | 'takeOver' | 'handBack' | 'input' | 'answer' | 'draftAgain' | 'approve' | 'snapshot' | 'page' | 'control' | 'attach' | 'attaching' | 'opening' | 'reload' | 'reloading'> & { onInput?: () => void };
export type ApplyOpts = {
  cfg: Pick<Config, 'home' | 'port' | 'fakeReader'>;
  runner?: (o: RunnerOpts) => Runner;
  /** One keep-open minute, in ms (a spec shortens it). */
  minuteMs?: number;
  tickMs?: number;
  /** The bound on one browser chore, in ms (a spec shortens it). */
  choreMs?: number;
};

type Row = typeof applyRuns.$inferSelect;
/** The first block with a definite signal, else the first pending one. */
const definiteFirst = (bs: ({ other: number; pending: boolean } | null)[]) => bs.find((b) => b && !b.pending) ?? bs.find((b) => b) ?? null;
/** Why a job was not queued. */
type SkipWhy = 'copy-applied' | 'not-in-inbox' | 'already-submitted' | 'no-url' | 'url-refused' | 'open';
const SLOT: readonly string[] = APPLY_SLOT_STATES;
const OPEN: readonly string[] = APPLY_OPEN_STATES;
const WEEK = 7 * 24 * 3600_000;
const FRAME_WAIT_MS = 15_000;
/** The screencast sends at most 10 frames a second; with no /apply/live poll for 20 s (above one 15 s wait) nobody is looking, and it stops. */
const CAST_GAP_MS = 100;
const CAST_IDLE_MS = 20_000;
const NO_FILE = 'There is no file to attach right now.';
const ATTACHING = 'Attaching your file…';
const MIME: Record<string, string> = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const LOOPBACK = /^(localhost|.*\.localhost)$/;

/** The run that holds the browser slot. */
type Live = {
  id: number;
  /** The service's chore generation when the run started: a callback after a chore timeout moved it is ignored. */
  gen: number;
  jobId: number;
  runner: Runner;
  job: { company: string; title: string; description: string };
  turn: ApplyTurn | null;
  steps: RunStep[];
  json: RunJson;
  /** Keep-open (I7): armed while `stopped` and no hand-back is deciding; closeAt = max(stoppedAt, lastInput) + keepMin minutes. */
  stopped: boolean;
  /** The hand-back in flight (a token: Take control ends it). */
  handing: object | null;
  /** Aborted when the run leaves the slot: an attach waiting on the page stops. */
  ended: AbortController;
  stoppedAt: number;
  lastInput: number;
  keepMin: number;
  closeAt: number | null;
  timer?: ReturnType<typeof setTimeout>;
  /** The close timer is armed, or its timed-out close has not settled (at most CLOSE_SETTLE_CAP_MS). */
  armed?: boolean;
  launchFailed: boolean;
  cast?: { page: Page; cdp: Promise<CDPSession> };
  /** The last /apply/live poll (or the run's start): the screencast runs only while someone polls. */
  polledAt: number;
  frame?: { jpeg: string; path: string; host: string };
};

/**
 * A job URL the agent may open: http(s) only; never this API itself (any IP literal or localhost on its port); outside fake mode, no
 * IP literal or localhost name (loopback, private and link-local addresses are all IP literals).
 */
export function urlRefused(url: string, cfg: Pick<Config, 'port' | 'fakeReader'>): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  // `localhost.` is localhost; an IPv6 literal is bracketed (`[::ffff:7f00:1]` is 127.0.0.1).
  const local = LOOPBACK.test(u.hostname.replace(/\.$/, '')) || isIP(u.hostname.replace(/^\[|\]$/g, '')) !== 0;
  // Any IP literal on the API's port may be the API itself: refused in every mode.
  if (local && port === cfg.port) return true;
  return !cfg.fakeReader && local;
}

/** Name, email and phone from the resume text: its first non-empty line, first email, first phone-like run of 7+ digits. */
export function basicsOf(text: string | null): { fullName: string | null; email: string | null; phone: string | null } {
  const t = text ?? '';
  const phone = (t.match(/\+?\(?\d[\d \t().-]*\d/g) ?? []).map((m) => m.trim()).find((m) => (m.match(/\d/g) ?? []).length >= 7) ?? null;
  return { fullName: t.split('\n').map((l) => l.trim()).find(Boolean) ?? null, email: t.match(/[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[A-Za-z]{2,}/)?.[0] ?? null, phone };
}

/** A name for a review as the person saw it: another page, or other values on it, has another name. */
const pageKey = (review: ReviewInfo) => createHash('sha256').update(JSON.stringify(review)).digest('hex').slice(0, 16);

@Injectable()
export class ApplyService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('apply');
  private readonly changes = new Changes();
  private live: Live | null = null;
  /** Runs in `confirm`: their runner, for a No's cleanup (its pages are closed). */
  private readonly confirming = new Map<number, Runner>();
  /** Cleanups that wait for a free slot (a No at confirm: a later run may be live on the same site). */
  private readonly deferred: ((stale: () => boolean) => Promise<void>)[] = [];
  /** The stored-origins clear: one identity, so tick can name it; a timed-out chore queues it, but a timed-out clear never does. */
  private readonly clearChore = (stale: () => boolean): Promise<void> => this.clearStored(stale);
  /** Browser chores (cleanups, resets) queued or running: the next run starts after them. */
  private chores = 0;
  /** The Greenhouse sign-in (or its check or logout) holds the browser: no run starts and no deferred cleanup runs until it lets go. */
  private login = false;
  /** Who holds `login` (for logs and the waiting view's log). */
  private loginLabel = '';
  /** Holds waiting for the browser, in order; tick() grants one when no run is live, no chore runs and no hold is open. */
  private readonly loginWaiters: (() => void)[] = [];
  /** The one serial chain every chore runs on: the browser has one profile, so two chores never overlap. */
  private chain: Promise<void> = Promise.resolve();
  /** Bumped when a chore times out: that chore's late side effects see stale() and stop. */
  private generation = 0;
  private interval?: ReturnType<typeof setInterval>;
  private down = false;
  private readonly minuteMs: number;
  private readonly newRunner: (o: RunnerOpts) => Runner;
  /** The context last handed to a runner, and the session cookies kept over a reset (a login must outlive the run). */
  // ponytail: the session cookies are kept in memory only; a restart drops them, as Chrome itself would. Upgrade path: keep them on disk if a session login must outlive a restart.
  private ctx?: BrowserContext;
  private carry: Cookie[] = [];

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly jobs: JobsService,
    private readonly profiles: ProfileService,
    private readonly saved: SavedAnswers,
    @Inject(APPLY_BROWSER) private readonly browser: Pick<LinkedinBrowser, 'context' | 'close'>,
    @Inject(APPLY_GATE) private readonly gate: Gate,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    @Inject(APPLY_OPTS) private readonly opts: ApplyOpts,
  ) {
    this.minuteMs = opts.minuteMs ?? 60_000;
    this.newRunner = opts.runner ?? ((o) => new ApplyRunner(o));
  }

  private get db() {
    return this.handle.db;
  }

  onModuleInit(): void {
    this.boot();
    this.jobs.onLeftInbox((id) => void this.onJobLeft(id).catch((e: unknown) => this.warn('job-left', e)));
    this.interval = setInterval(() => this.tick(), this.opts.tickMs ?? 2000);
    this.interval.unref();
    this.tick();
  }

  onModuleDestroy(): void {
    this.down = true;
    clearInterval(this.interval);
    if (this.live) this.endLive(this.live);
  }

  /** I8: after a restart no run holds the slot; one that may have sent asks the user. Queued runs stay. */
  boot(): void {
    dropSessions(join(this.opts.cfg.home, APPLY_PROFILE)); // a crash left them on disk
    const at = new Date(this.now());
    this.db.transaction((tx) => {
      tx.update(applyRuns).set({ state: 'confirm', reason: null }).where(inArray(applyRuns.state, ['submitting', 'confirm'])).run();
      // A slot run the user may have sent from under control (the runner's maybeSent write) asks too.
      tx.update(applyRuns).set({ state: 'confirm', reason: null, fieldsJson: sql`json_set(${applyRuns.fieldsJson}, '$.youSent', json('true'))` })
        .where(and(inArray(applyRuns.state, [...APPLY_SLOT_STATES]), sql`${safeExtract(applyRuns.fieldsJson, '$.maybeSent')} = 1`)).run();
      tx.update(applyRuns).set({ state: 'closed', reason: 'restart', endedAt: at }).where(inArray(applyRuns.state, [...APPLY_SLOT_STATES])).run();
    });
    this.deferred.push(this.clearChore); // the site storage of runs a restart cut short or a No left waiting, before the next run starts
  }

  /**
   * Clears the site storage of every closed run still holding `cleanup` origins, each run once. Cookies are left (their snapshot
   * is in memory only). A run whose clear fails keeps its origins for the next boot.
   */
  private async clearStored(stale: () => boolean = () => false): Promise<void> {
    const rows = this.db.select().from(applyRuns).where(and(eq(applyRuns.state, 'closed'), sql`${safeArrayLength(applyRuns.fieldsJson, '$.cleanup')} > 0`)).all();
    if (!rows.length) return;
    try {
      for (const r of rows) {
        if (stale()) return;
        const json = this.json(r);
        const ctx = await this.context(stale);
        if (stale()) return; // the chore timed out while the browser was starting: a later run may hold the slot
        await clearUnsent(ctx, { origins: json.cleanup ?? [], atFirstFill: null, walls: [] }, stale);
        if (stale()) return; // not all cleared: the row keeps its origins
        this.db.update(applyRuns).set({ fieldsJson: JSON.stringify({ ...json, cleanup: [] }) }).where(eq(applyRuns.id, r.id)).run();
      }
    } finally {
      await this.reset(stale);
    }
  }

  // --- the queue ---

  enqueue(ids: number[]): { queued: { jobId: number; runId: number }[]; skipped: { id: number; why: SkipWhy }[] } {
    if (!this.prof().applyEnabled) throw new ConflictException(OFF);
    if (storedApply(this.prof().applyJson).basicsConfirmed !== true) throw new ConflictException(NO_BASICS);
    const byId = new Map(this.jobs.list().jobs.map((j) => [j.id, j]));
    const skipped: { id: number; why: SkipWhy }[] = [];
    const take: JobSummary[] = [];
    for (const id of new Set(ids)) {
      const j = byId.get(id);
      if (j?.copyBlock) skipped.push({ id, why: 'copy-applied' }); // before not-in-inbox, which a stopped copy also is
      else if (!j || !inInbox(j)) skipped.push({ id, why: 'not-in-inbox' });
      else if (j.agentApplied) skipped.push({ id, why: 'already-submitted' }); // an Undo of the move to Applied brings the job back, not a second application
      else if (!j.url) skipped.push({ id, why: 'no-url' });
      else if (urlRefused(j.url, this.opts.cfg)) skipped.push({ id, why: 'url-refused' });
      else take.push(j);
    }
    // Best fit first; unscored last. The place in the queue outlives the wait for a match, so a job shown as matching goes by its score as it stands.
    const fit = this.jobs.scoresOf(take.map((j) => j.id));
    take.sort((a, b) => (fit.get(b.id) ?? -Infinity) - (fit.get(a.id) ?? -Infinity));
    const queued: { jobId: number; runId: number }[] = [];
    for (const j of take) {
      try {
        const r = this.db.insert(applyRuns).values({ jobId: j.id, state: 'queued', pos: this.queuedPos(this.db, 'last'), createdAt: new Date(this.now()) }).returning({ id: applyRuns.id }).get();
        queued.push({ jobId: j.id, runId: r.id });
      } catch (e) {
        // I9: the one-open-run index refuses a job with an open run.
        if (!String(e).includes('UNIQUE')) throw e;
        skipped.push({ id: j.id, why: 'open' });
      }
    }
    this.changed();
    return { queued, skipped };
  }

  remove(runId: number): void {
    this.row(runId);
    const n = this.db.update(applyRuns).set({ state: 'closed', reason: 'removed', endedAt: new Date(this.now()) }).where(and(eq(applyRuns.id, runId), eq(applyRuns.state, 'queued'))).run().changes;
    if (!n) throw new ConflictException('That run has already started.');
    this.changed();
  }

  async stop(runId: number): Promise<void> {
    const r = this.row(runId);
    if (r.state === 'queued') return this.remove(runId);
    const l = this.slot(runId);
    if (r.state === 'stopped') return l.runner.close('closed-by-you');
    await l.runner.stop();
  }

  /** Close now (a stopped run's page). */
  async close(runId: number): Promise<void> {
    const l = this.slot(runId, ['stopped']);
    await l.runner.close('closed-by-you');
  }

  /** The job's open run closes (closed-by-you) and a new run is queued first, in one transaction. */
  startOver(runId: number): number {
    if (!this.prof().applyEnabled) throw new ConflictException(OFF);
    const r = this.row(runId);
    const open = this.openRun(r.jobId);
    // The user sent the form under control: whether it went through is theirs to answer, and Start over would close the run unasked.
    if (open && this.json(open).maybeSent) {
      if (this.live?.id === open.id) void this.live.runner.close('closed-by-you').catch((e: unknown) => this.warn('close-error', e)); // the runner moves to confirm
      throw new ConflictException('This one may have been sent. Answer Did it go through? first.');
    }
    if (r.state === 'submitted' || (open && (open.state === 'confirm' || open.state === 'submitting'))) throw new ConflictException('That run may have sent the application.');
    const refusal = this.canStart(r.jobId);
    if (refusal) throw new ConflictException(refusal.message);
    const l = open && this.live?.id === open.id ? this.live : null;
    const at = new Date(this.now());
    const id = this.db.transaction((tx) => {
      if (open) {
        const n = tx.update(applyRuns).set({ state: 'closed', reason: this.endReason(open.state, open.reason, 'closed-by-you'), endedAt: at }).where(and(eq(applyRuns.id, open.id), eq(applyRuns.state, open.state))).run().changes;
        if (!n) throw new ConflictException('That run changed meanwhile.');
      }
      return tx.insert(applyRuns).values({ jobId: r.jobId, state: 'queued', pos: this.queuedPos(tx, 'first'), createdAt: at }).returning({ id: applyRuns.id }).get().id;
    });
    if (l) {
      // Its pages close (and what the sites kept is cleared) before the next run starts.
      this.freeSlot(l);
    }
    this.changed();
    return id;
  }

  /**
   * Why a reopen may not start now, or a Start over may not queue a run (design A3); null when it may. Built from
   * enqueue's skips and tick's holds. With `row`, the run to reopen, it also needs the slot free, since a reopen starts at
   * once. `busy` with `choresOnly()` says the chores are all that stands in the way.
   */
  canStart(jobId: number, row?: Row): { code: 'busy' | 'refused'; message: string } | null {
    const no = (message: string, code: 'busy' | 'refused' = 'refused') => ({ code, message });
    const [j] = this.jobs.summariesOf([jobId]);
    const block = definiteFirst([this.jobs.applyBlock(jobId), row ? this.waitBlock(row) : null]);
    const copy = block?.pending ? COPY_PENDING : COPY_APPLIED;
    if (j?.copyBlock) return no(copy); // before the Inbox, which a stopped copy also left
    if (!j || !inInbox(j)) return no(LEFT_INBOX);
    if (j.agentApplied) return no('You already applied to this job.');
    // A pending block holds a queued run in tick; a reopen has no queue to wait in.
    if (block && (row || !block.pending)) return no(copy);
    // After every other job check: detail() leaves this one out, and it must hide none of them.
    if (storedApply(this.prof().applyJson).basicsConfirmed !== true) return no(NO_BASICS);
    if (!row) return null;
    if (!this.prof().applyEnabled) return no(OFF);
    const held = !!(this.down || this.live || this.login || this.loginWaiters.length || this.chores || this.deferred.length);
    const busy = () => no('The browser is busy. Try again in a moment.', 'busy');
    if (held && !this.choresOnly()) return busy();
    // Before the chores' own busy: no wait for them would change these answers.
    if (this.openRun(jobId)) return no(HAS_RUN);
    if (row.state !== 'closed' || !REOPENABLE.has(row.reason ?? '')) return no("This run can't be opened again.");
    return held ? busy() : null;
  }

  /** Why the panel offers no start. No `row`: a busy browser is shown on its own. Unconfirmed details are the person's to fix, so the
   * buttons stay and the press says why. */
  private startBlock(r: Row): string | null {
    const message = this.canStart(r.jobId)?.message;
    if (message && message !== NO_BASICS) return message;
    const open = this.openRun(r.jobId);
    return open && open.id !== r.id ? HAS_RUN : null;
  }

  /** The page a run can be opened on again: where it last was, else its first form page, else the post. */
  usableUrl(json: RunJson, jobUrl: string | null): string | null {
    return [json.lastUrl, json.landedUrl, jobUrl].find((u): u is string => !!u && !urlRefused(u, this.opts.cfg)) ?? null;
  }

  /** Chores are all that holds the browser: they end by themselves, so a reopen waits for them. */
  private choresOnly(): boolean {
    return !!this.chores && !this.live && !this.login && !this.loginWaiters.length && !this.deferred.length;
  }

  /** Returns once chores are no longer the only hold on the browser, or after one chore's bound (a cleanup has measured 37 s). */
  private async choresDone(): Promise<void> {
    let late = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        late = true;
        resolve();
      }, this.opts.choreMs ?? CHORE_MS);
    });
    // A chore queued meanwhile makes a new `chain`: the loop waits for that one too, within the same bound.
    while (!late && this.choresOnly()) await Promise.race([this.chain, bound]);
    clearTimeout(timer);
  }

  /** A closed run's page again, empty, under the person's control (design A4): a new run, born `starting`, never queued. */
  async reopen(runId: number): Promise<number> {
    // The page is closed before Chrome has reset: a press in between waits, unless it would be refused anyway. Nothing
    // below the wait awaits, so what canStart reads still holds when the row is written, and a second press sees this run.
    // choresDone returns at once when something besides the chores holds the browser.
    let r = this.row(runId);
    let refusal = this.canStart(r.jobId, r);
    if (refusal?.code === 'busy') {
      await this.choresDone();
      r = this.row(runId);
      refusal = this.canStart(r.jobId, r);
    }
    if (refusal) throw new ConflictException(refusal.message);
    const old = this.json(r);
    const url = this.usableUrl(old, this.jobUrl(r.jobId));
    if (!url) throw new ConflictException("That page can't be opened here.");
    // The URLs are carried, so this run can be reopened in turn before it has any of its own.
    const seed = { reopenOf: r.id, lastUrl: old.lastUrl, landedUrl: old.landedUrl };
    const at = new Date(this.now());
    const row = this.db.insert(applyRuns).values({ jobId: r.jobId, state: 'starting', createdAt: at, startedAt: at, fieldsJson: JSON.stringify(seed) }).returning().get();
    try {
      this.start(row, url, { reopen: true, seed });
    } catch (e) {
      // Never left in the slot: nothing would ever end it.
      this.end(row.id, 'starting', 'crash');
      if (this.live?.id === row.id) this.endLive(this.live);
      this.changed();
      throw e;
    }
    this.log.log({ event: 'reopen', runId: row.id, reopenOf: r.id });
    return row.id;
  }

  next(runId: number): void {
    this.row(runId);
    const n = this.db.update(applyRuns).set({ pos: this.queuedPos(this.db, 'first') }).where(and(eq(applyRuns.id, runId), eq(applyRuns.state, 'queued'))).run().changes;
    if (!n) throw new ConflictException('That run is not queued.');
    this.changed();
  }

  setPaused(p: boolean): void {
    this.profiles.setApplyPaused(p);
    this.changed();
  }

  /**
   * Off (design §4): the ids the caller was shown must cover every queued run and the live one (else 409, nothing changed); the flag and
   * the queued rows go in one transaction; the live run is stopped (a maybe-sent run lands in `confirm` and stays answerable, I8; a stop that throws is logged and the run lands in `confirm` the same way) and
   * its slot freed at once, its browser close left to the chore chain (startOver's pattern, I9). On: just the flag.
   */
  async setEnabled(on: boolean, stopRuns?: number[]): Promise<EnabledResult> {
    if (on) {
      this.profiles.setApplyEnabled(true);
      this.log.log({ event: 'apply-enabled' });
      this.changed();
      return { removed: 0, liveEnd: null };
    }
    const l = this.live;
    const queued = this.db.select({ id: applyRuns.id }).from(applyRuns).where(eq(applyRuns.state, 'queued')).all().map((r) => r.id);
    const ids = [...queued, ...(l ? [l.id] : [])];
    const shown = new Set(stopRuns);
    if (ids.some((id) => !shown.has(id))) throw new ConflictException({ message: 'The runs changed. Check the list and try again.', queued: queued.length, live: l ? 1 : 0, ids });
    const removed = this.db.transaction((tx) => {
      tx.update(profile).set({ applyEnabled: false }).where(eq(profile.id, 1)).run();
      return tx.update(applyRuns).set({ state: 'closed', reason: 'removed', endedAt: new Date(this.now()) }).where(eq(applyRuns.state, 'queued')).run().changes;
    });
    let liveEnd: ApplyState | null = null;
    if (l) {
      // The off is saved: a stop that fails is logged. Whether the form was sent is unknown, so the run is asked about (confirm, I8) and its slot freed; resetBrowser (in toConfirm) closes the browser. The runner is dropped from `confirming` (its context is gone), so a No clears the stored origins instead of closing it.
      let failed = false;
      await l.runner.stop().catch((e: unknown) => {
        failed = true;
        this.log.warn({ event: 'apply-disable-stop-failed', run: l.id, error: e instanceof Error ? e.message : String(e) });
      });
      if (failed && this.live === l) {
        this.toConfirm(l);
        this.confirming.delete(l.id);
      }
      liveEnd = this.row(l.id).state as ApplyState;
      if (liveEnd === 'stopped' && this.live === l) {
        this.end(l.id, 'stopped', 'closed-by-you');
        liveEnd = 'closed';
        this.freeSlot(l);
      }
    }
    this.log.log({ event: 'apply-disabled', removed, live: l?.id ?? null, liveEnd });
    this.changed();
    return { removed, liveEnd };
  }

  // --- a run's actions ---

  confirm(runId: number, sent: boolean): void {
    const r = this.row(runId);
    if (r.state !== 'confirm') throw new ConflictException('That run is not asking whether it went through.');
    const runner = this.confirming.get(runId);
    this.confirming.delete(runId);
    if (sent) return this.markSubmitted(r, this.json(r));
    this.end(runId, 'confirm', 'not-sent');
    // The clear waits for a free slot: a later run may be live on the same site (its storage must stay).
    // After a restart there is no runner: the origins on the row are cleared instead.
    this.deferred.push(runner ? (stale) => runner.close('not-sent', stale) : this.clearChore);
    this.changed();
  }

  keepOpen(runId: number): void {
    const l = this.slot(runId, ['stopped']);
    l.lastInput = this.now();
    this.schedule(l);
    this.changed();
  }

  async control(runId: number, take: boolean): Promise<void> {
    const l = this.slot(runId);
    if (l.runner.attaching) throw new ConflictException(ATTACHING); // Take control, Hand back and Try again all end here
    // Asked here too: `drive` swallows a hand-back's refusal, so the caller would be told it went through.
    if (l.runner.reloading) throw new ConflictException('Reloading…');
    if (take) {
      await l.runner.takeOver(); // a page that did not load is loaded again first: its failure is the press's 409
      l.handing = null; // the runner drops a hand-back still deciding
      l.runner.onInput?.(); // counts as use: a stopped page's idle window starts again
      return;
    }
    if (l.runner.control !== 'user' && !(this.row(runId).state === 'stopped' && l.runner.page)) throw new ConflictException('Nothing to hand back.');
    // A hand-back is not idle: no keep-open close while it decides. However it ends (resumed, taken back, refused,
    // aborted), a run still stopped is armed again from then.
    const me = {};
    l.handing = me;
    this.schedule(l);
    // Hand back (or Try again on a stopped page) runs the agent on: not awaited past its start.
    this.drive(l, l.runner.handBack().finally(() => {
      if (l.handing !== me) return;
      l.handing = null;
      if (this.live !== l) return; // closed meanwhile: no timer on a dead run
      l.lastInput = this.now();
      this.schedule(l);
    }));
  }

  /** Puts the user's file (or their saved resume) into the file field the run is asking about; 'taken' or the page's reason for refusing it. */
  async attach(runId: number, f: { saved: true } | { originalname: string; mimetype: string; buffer: Buffer }, signal: AbortSignal): Promise<'taken' | { refused: string }> {
    const l = this.live;
    // Only a run the user drives, or one stopped on a needs-file field, can be asked for a file; a hand-back deciding is not asking.
    const r = this.row(runId); // an unknown run id is 404, as for every run route
    if (!l || l.id !== runId || l.handing || !(l.runner.control === 'user' || (r.state === 'stopped' && r.reason === 'needs-file'))) throw new ConflictException(NO_FILE);
    const file = 'saved' in f ? { ...this.savedResume(), saved: true } : { name: basename(f.originalname), mimeType: f.mimetype, buffer: f.buffer, saved: false };
    if (!file.name) throw new BadRequestException('Choose a file to attach.');
    // It counts as the user's last action, so a stopped page's keep-open window starts again from here and from its end.
    l.lastInput = this.now();
    this.schedule(l);
    const ending = AbortSignal.any([signal, l.ended.signal]);
    try {
      return await l.runner.attach(file, ending);
    } catch (e) {
      if (e instanceof AttachError) throw new ConflictException({ 'no-ask': NO_FILE, busy: ATTACHING, 'page-changed': 'The page changed; take control and attach it there.' }[e.code]);
      // The run ended (or the caller left) while the page was awaited: a refusal like the others, not a server error.
      if (ending.aborted) throw new ConflictException('The run ended before the file was attached.');
      throw e;
    } finally {
      if (this.live === l) {
        l.lastInput = this.now();
        this.schedule(l);
      }
    }
  }

  /** The saved resume's file in the home folder (the stored name cut to its base name). */
  private resumePath(file: string | null): string | null {
    return file ? join(this.opts.cfg.home, 'resume', basename(file)) : null;
  }

  /** The profile's saved resume; 409 when there is none. */
  savedResume(): { name: string; mimeType: string; buffer: Buffer } {
    const path = this.resumePath(this.prof().resumeFile);
    try {
      if (!path) throw new Error('none');
      const name = basename(path);
      return { name, mimeType: MIME[extname(name).toLowerCase()] ?? 'application/octet-stream', buffer: readFileSync(path) };
    } catch {
      throw new ConflictException('Your saved resume is missing.');
    }
  }

  async input(runId: number, e: ViewInput): Promise<void> {
    const { runner } = this.slot(runId);
    await (e.type === 'reload' ? runner.reload() : runner.input(e));
  }

  answer(runId: number, a: z.infer<typeof AnswerInput>): void {
    // I6: the runner remembers only on Remember; SavedAnswers never keeps an essay.
    this.slot(runId).runner.answer(a, (label, value, essay) => this.saved.remember(label, value, { essay }));
  }

  async draftAgain(runId: number, fieldId: string, mine?: string): Promise<boolean> {
    return this.slot(runId).runner.draftAgain(fieldId, mine);
  }

  approve(runId: number, page?: string): void {
    const { runner } = this.slot(runId);
    const { review } = runner.snapshot();
    if (page !== undefined && (!review || pageKey(review) !== page)) throw new ConflictException('The page changed. Check it again.');
    runner.approve();
  }

  // --- reads ---

  summary(): ApplyData {
    const since = new Date(this.now() - WEEK);
    const rows = this.db.select().from(applyRuns)
      .where(or(inArray(applyRuns.state, [...APPLY_OPEN_STATES]), and(isNotNull(applyRuns.endedAt), gte(applyRuns.endedAt, since))))
      .orderBy(asc(applyRuns.pos), asc(applyRuns.id)).all();
    const sums = this.summaries(rows.map((r) => r.jobId));
    const now = rows.find((r) => SLOT.includes(r.state));
    // A copy-pending row says the job waits in the queue: once the run it was put back as has left the queue, that run tells the rest.
    const settled = (r: Row) => r.reason === 'copy-pending' && rows.some((x) => x.jobId === r.jobId && x.id > r.id && x.state !== 'queued');
    const finished = rows.filter((r) => (r.state === 'confirm' || r.state === 'submitted' || r.state === 'closed') && !settled(r))
      // Did it go through? first, then newest first.
      .sort((a, b) => Number(b.state === 'confirm') - Number(a.state === 'confirm') || (b.endedAt?.getTime() ?? 0) - (a.endedAt?.getTime() ?? 0) || b.id - a.id)
      .map((r) => this.view(r, sums));
    const nowView = now ? this.view(now, sums) : null;
    return {
      now: nowView,
      queue: rows.filter((r) => r.state === 'queued').map((r) => this.view(r, sums)),
      finished,
      paused: this.profiles.applyPaused(),
      enabled: this.prof().applyEnabled,
      ...(this.login && { signIn: true as const }),
      ...(this.live?.armed && { closing: true as const }),
      needsYou: [nowView, ...finished].filter((v) => v && needsYouOf(v)).length,
    };
  }

  detail(runId: number): ApplyRunDetail {
    const r = this.row(runId);
    const l = this.live?.id === runId ? this.live : null;
    const snap = l?.runner.snapshot();
    const json = l?.json ?? (storedRun(r.fieldsJson) ?? null);
    return {
      ...this.view(r, this.summaries([r.jobId])),
      postLine: this.jobs.postLineOf(r.jobId),
      undoableForMs: r.state === 'submitted' ? this.jobs.sendUndoMs(r.jobId) : 0,
      steps: l?.steps ?? this.steps(r),
      questions: snap?.questions ?? [],
      drafts: snap?.drafts ?? [],
      review: snap?.review ? { ...snap.review, key: pageKey(snap.review) } : null,
      closeAt: l?.closeAt ? new Date(l.closeAt).toISOString() : null,
      keepOpenMin: l?.stopped ? l.keepMin : this.prof().applyKeepOpenMin,
      record: json ? applyRecordOf(json) : null,
      host: snap?.host ?? json?.host ?? null,
      stepOf: snap?.stepOf ?? null,
      page: snap?.page ?? json?.pages ?? 1,
      appliedBefore: json?.appliedBefore ? this.jobs.ref(json.appliedBefore) : null,
      ask: snap?.ask ?? null,
      savedResume: this.prof().resumeFile,
      pageUrl: snap?.url ?? this.usableUrl(json ?? EMPTY, this.jobUrl(r.jobId)),
      reopenOf: json?.reopenOf ?? null,
      youSent: json?.youSent,
      opening: !!l?.runner.opening && r.state !== 'stopped', // a Stop or a failed load ends it before the runner does
      startBlock: r.state === 'closed' || r.state === 'stopped' ? this.startBlock(r) : null,
    };
  }

  /** The live run's newest frame once anything changed after `after`; null after 15 s of no change. */
  async frame(after: number): Promise<ApplyFrame | null> {
    this.polled();
    const woke = await this.changes.wait(after, FRAME_WAIT_MS);
    this.polled();
    if (!woke) return null;
    const l = this.live;
    return { seq: this.changes.seq, runId: l?.id ?? null, ...l?.frame };
  }

  /** A viewer is looking: the screencast runs (again, after it stopped for want of one). */
  private polled(): void {
    const l = this.live;
    if (!l) return;
    l.polledAt = this.now();
    if (!l.cast) this.watch(l);
  }

  screenshot(runId: number): Buffer {
    this.row(runId);
    try {
      return readFileSync(join(this.opts.cfg.home, 'apply', `${runId}.jpg`));
    } catch {
      throw new NotFoundException('That run has no screenshot.');
    }
  }

  basics(): { fullName: string | null; email: string | null; phone: string | null; city: string | null } {
    return { ...basicsOf(this.prof().resumeText), city: this.profiles.get().homeCity };
  }

  // --- the slot ---

  /**
   * Starts the oldest queued run (pos, id) when no run holds the slot, the queue is not paused and no cleanup is running;
   * a queued job that left the Inbox meanwhile closes job-moved; one that became a copy of an applied job closes copy-applied,
   * or waits while that job's only signal is pending. Cleanups waiting for a free slot run first.
   */
  private tick(): void {
    // `login` first, before the deferred flush: a No at confirm while the sign-in is open must not clear or reset under it.
    if (this.down || this.live || this.login) return;
    for (const f of this.deferred.splice(0)) this.after(f === this.clearChore ? 'clear' : 'cleanup', f);
    if (this.chores) return;
    const hold = this.loginWaiters.shift();
    if (hold) return hold();
    if (this.profiles.applyPaused()) return;
    if (!this.prof().applyEnabled) return;
    // A snapshot, oldest first, never a re-read of the head: a run held by a pending copy (Did it go through? on the other job)
    // stays queued and the next is tried, where a `while … .get()` would re-read the same held row forever.
    for (const r of this.db.select().from(applyRuns).where(eq(applyRuns.state, 'queued')).orderBy(asc(applyRuns.pos), asc(applyRuns.id)).all()) {
      if (this.live) return; // start() filled the slot
      const j = this.db.select().from(jobs).where(eq(jobs.id, r.jobId)).get();
      if (!j || !inInbox(j) || !j.url) {
        this.end(r.id, 'queued', 'job-moved');
        this.changes.bump(); // not changed(): no nested tick
        continue;
      }
      const block = definiteFirst([this.jobs.applyBlock(r.jobId), this.waitBlock(r)]);
      if (block?.pending) continue;
      if (block) {
        this.db.update(applyRuns).set({ fieldsJson: JSON.stringify({ ...this.json(r), appliedBefore: block.other }) }).where(eq(applyRuns.id, r.id)).run();
        this.end(r.id, 'queued', 'copy-applied');
        this.changes.bump();
        continue;
      }
      this.start(r, j.url);
    }
  }

  /**
   * The Greenhouse sign-in's guard (a LinkedinLane-shaped ViewSite guard): `acquire` waits while a run is live or a chore
   * runs, then holds the browser (`login`) until the release; the release ticks so a queued run starts. A wait that is
   * aborted rejects and leaves the line.
   */
  loginGuard(): { readonly busy: boolean; holderLabels(): string[]; acquire(label: string, signal: AbortSignal): Promise<() => void> } {
    // Busy for any holder: a run, a chore or another login hold (a view queued behind a check shows waiting).
    const busy = () => !!(this.live || this.chores || this.login);
    return {
      get busy() {
        return busy();
      },
      holderLabels: () => [...(this.live ? ['run'] : []), ...(this.chores ? ['chore'] : []), ...(this.login ? [this.loginLabel] : [])],
      acquire: (label, signal) =>
        new Promise((resolve, reject) => {
          if (signal.aborted) return reject(signal.reason);
          const grant = () => {
            signal.removeEventListener('abort', leave);
            this.login = true;
            this.loginLabel = label;
            let held = true;
            resolve(() => {
              if (!held) return;
              held = false;
              this.login = false;
              this.loginLabel = '';
              // Chrome closes and its session files (typed codes and passwords) go, as after a run; the session cookies carry.
              // Queued before the tick so no run starts on the browser being closed.
              if (this.ctx) this.resetBrowser();
              this.tick();
            });
          };
          const leave = () => {
            this.loginWaiters.splice(this.loginWaiters.indexOf(grant), 1);
            reject(signal.reason);
          };
          this.loginWaiters.push(grant);
          signal.addEventListener('abort', leave, { once: true });
          this.tick();
        }),
    };
  }

  private start(r: Row, url: string, o: { reopen?: boolean; seed?: Partial<RunJson> } = {}): void {
    const d = this.jobs.detail(r.jobId);
    this.db.update(applyRuns).set({ state: 'starting', startedAt: new Date(this.now()) }).where(eq(applyRuns.id, r.id)).run();
    const l = { id: r.id, gen: this.generation, jobId: r.jobId, job: { company: d.company ?? '', title: d.title ?? '', description: d.parse?.description ?? '' }, turn: null, steps: [], json: { ...EMPTY, companyKey: companyKey(d.company ?? ''), ...o.seed }, stopped: false, handing: null, ended: new AbortController(), polledAt: this.now(), stoppedAt: 0, lastInput: 0, keepMin: 10, closeAt: null, launchFailed: false } as Omit<Live, 'runner'> as Live;
    l.runner = this.newRunner({
      context: (stale) => this.context(stale).catch((e: unknown) => {
        l.launchFailed = true;
        throw e;
      }),
      gate: this.gate,
      models: this.models,
      host: this.hostFor(l),
      now: this.now,
    });
    l.runner.onInput = () => {
      l.lastInput = this.now();
      this.schedule(l);
    };
    this.live = l;
    this.changed();
    this.drive(l, l.runner.run(url, { reopen: o.reopen, formBefore: !!o.seed?.landedUrl }));
  }

  /** Force-closes the apply browser (Chrome killed by its verified PID after the browser's own bound): a login hold that outlived its bound. */
  closeBrowser(): Promise<void> {
    this.ctx = undefined;
    return this.browser.close();
  }

  /** The apply browser's context; after a reset, with the session cookies it had. Public so the Greenhouse sign-in shares its cookie carry. */
  async context(stale: () => boolean = () => false): Promise<BrowserContext> {
    const c = await this.browser.context();
    if (stale()) return c; // the caller's chore timed out during the launch: `ctx` and the carry are the next run's
    this.ctx = c;
    const carry = this.carry.splice(0);
    if (carry.length) await c.addCookies(carry).catch((e: unknown) => this.warn('cookies', e));
    return c;
  }

  /**
   * A run ended (closed, or at confirm with its pages closed): Chrome closes and its session files, which hold the
   * form's values and POST bodies, are deleted. The session cookies come back on the next context (logins stay).
   */
  private resetBrowser(): void {
    this.after('reset', (stale) => this.reset(stale));
  }

  private async reset(stale: () => boolean = () => false): Promise<void> {
    if (stale()) return; // a late clear's reset: the context is the next run's
    const c = this.ctx;
    this.ctx = undefined;
    // A second reset with no context in between keeps what the first carried.
    if (c) this.carry = (await c.cookies().catch(() => [])).filter((k) => k.expires === -1);
    if (stale()) return; // timed out meanwhile: the browser is the next run's now
    await this.browser.close();
    if (stale()) return;
    dropSessions(join(this.opts.cfg.home, APPLY_PROFILE));
  }

  /** A runner promise: an error (not a refusal) closes the run, `browser` when Chrome did not start, else `crash`. */
  private drive(l: Live, p: Promise<void>): void {
    p.catch((e: unknown) => {
      if (e instanceof HttpException) return;
      this.warn('run-error', e);
      if (this.live === l) return l.runner.close(l.launchFailed ? 'browser' : 'crash');
    }).catch((e: unknown) => this.warn('close-error', e));
  }

  /** A run whose generation is stale (a chore timed out since it started) never touches the slot or the browser again. Reads are never refused. */
  private hostFor(l: Live): RunHost {
    const raw = this.rawHostFor(l);
    const reads = new Set<string>(['job', 'profile', 'saved', 'firstForEmployer', 'include', 'blocked']);
    const guard = (name: string, f: (...a: unknown[]) => void) => (...a: unknown[]): void => {
      if (l.gen === this.generation) return f(...a);
      this.log.warn({ event: 'stale-host-call', run: l.id, call: name });
    };
    return Object.fromEntries(Object.entries(raw).map(([k, f]) => [k, reads.has(k) ? f : guard(k, f as (...a: unknown[]) => void)])) as unknown as RunHost;
  }

  private rawHostFor(l: Live): RunHost {
    const isLive = () => this.live === l;
    return {
      job: () => {
        const j = this.db.select().from(jobs).where(eq(jobs.id, l.jobId)).get();
        return { ...l.job, url: j?.url ?? '', ingested: !!j && inInbox(j) };
      },
      profile: () => {
        const p = this.prof();
        return { details: storedApply(p.applyJson), resumePath: this.resumePath(p.resumeFile), resumeText: p.resumeText, stop: p.applyStop as ApplyStop, reviewAt: p.applyReviewAt as ApplyReviewAt, toolCalls: p.toolCalls }; // needsReview reads anything but 'end' as page
      },
      saved: () => this.saved.list(),
      include: () => {
        const r = this.db.select().from(mcpServers).where(eq(mcpServers.kind, 'reports')).get();
        return r ? prefixedInclude(reportsConfig(r.configJson)) : [];
      },
      firstForEmployer: (host) => this.firstForEmployer(l, host),
      blocked: (url, full = false) => {
        const j = this.db.select().from(jobs).where(eq(jobs.id, l.jobId)).get();
        if (!j || j.applyAgainAt !== null) return null;
        return definiteFirst([this.jobs.appliedPosting(url, l.jobId), full ? this.jobs.applyBlock(l.jobId) : null]);
      },
      setState: (s, o) => {
        if (!isLive()) return;
        if (s === 'confirm') return this.toConfirm(l);
        l.turn = s === 'waiting' ? (o?.turn ?? null) : null;
        this.db.update(applyRuns).set({ state: s, reason: s === 'stopped' ? (o?.reason ?? null) : null }).where(eq(applyRuns.id, l.id)).run();
        l.stopped = s === 'stopped';
        if (l.stopped) {
          l.stoppedAt = this.now();
          l.keepMin = this.prof().applyKeepOpenMin;
        }
        this.schedule(l);
        this.changed();
      },
      commitSubmitting: () => {
        if (isLive()) this.db.update(applyRuns).set({ state: 'submitting', reason: null }).where(eq(applyRuns.id, l.id)).run();
      },
      step: (s) => {
        l.steps.push({ at: new Date(this.now()).toISOString(), ...s });
        this.db.update(applyRuns).set({ stepsJson: JSON.stringify(l.steps) }).where(eq(applyRuns.id, l.id)).run();
        if (isLive()) this.syncOrigins(l);
        this.changed();
      },
      record: (patch) => this.record(l, patch),
      submitted: (jpeg, confirmation) => {
        if (jpeg) {
          mkdirSync(join(this.opts.cfg.home, 'apply'), { recursive: true });
          writeFileSync(join(this.opts.cfg.home, 'apply', `${l.id}.jpg`), jpeg);
        }
        l.json = { ...l.json, confirmation: confirmation || null, screenshot: jpeg ? `apply/${l.id}.jpg` : null };
        this.endLive(l);
        // The runner marks itself submitted right after this returns; then its pages close, before the next run starts.
        // The browser resets with it: the runner's own close does not reach host.closed once it is submitted (final review R1).
        this.after('submitted-close', async (stale) => {
          await Promise.resolve();
          await l.runner.close('closed-by-you').finally(() => this.reset(stale));
        });
        this.markSubmitted(this.row(l.id), l.json);
      },
      closed: (reason) => {
        const r = this.db.select().from(applyRuns).where(eq(applyRuns.id, l.id)).get();
        // A close while the release may have sent (a crash mid-release) asks the user, never "not submitted".
        if (r?.state === 'submitting') this.db.update(applyRuns).set({ state: 'confirm', reason: null }).where(eq(applyRuns.id, l.id)).run();
        else if (r && OPEN.includes(r.state)) this.db.transaction(() => {
          this.end(l.id, r.state, reason);
          if (reason === 'copy-pending') this.requeueHeld(l.jobId, l.json.appliedBefore);
        });
        if (isLive()) this.endLive(l);
        this.resetBrowser();
        this.changed();
      },
      changed: () => {
        if (isLive()) this.watch(l);
        this.changed();
      },
    };
  }

  /** A run closed copy-pending goes back to the head of the queue, held by `waitOn` until that job's "Did it go through?" is answered
   * (tick). Not for a job that left the Inbox meanwhile. */
  private requeueHeld(jobId: number, waitOn: number | undefined): void {
    const j = this.db.select().from(jobs).where(eq(jobs.id, jobId)).get();
    if (!j || !inInbox(j) || waitOn === undefined) return;
    // Off: not user-initiated, so no throw; the held run is born closed.
    const off = !this.prof().applyEnabled;
    this.db.insert(applyRuns).values({ jobId, ...(off ? { state: 'closed', reason: 'removed', endedAt: new Date(this.now()) } : { state: 'queued' }), pos: this.queuedPos(this.db, 'first'), createdAt: new Date(this.now()), fieldsJson: JSON.stringify({ waitOn }) }).run();
  }

  /** The job a queued run put back by a copy-pending stop waits on, while this job is not overridden: pending until it is answered,
   * definite after a Yes, null after a No (that job then has no applied signal). */
  private waitBlock(r: Row): { other: number; pending: boolean } | null {
    const w = this.json(r).waitOn;
    if (typeof w !== 'number') return null;
    if (this.db.select({ again: jobs.applyAgainAt }).from(jobs).where(eq(jobs.id, r.jobId)).get()?.again) return null;
    const a = appliedOf(this.db, [w]).get(w);
    return a ? { other: w, pending: a.pending } : null;
  }

  /** Q-C: no submitted run to this job, or to this job's company (its key is on the run row), on `host`. */
  private firstForEmployer(l: Live, host: string): boolean {
    const key = companyKey(l.job.company);
    const same = key ? or(eq(applyRuns.jobId, l.jobId), sql`${safeExtract(applyRuns.fieldsJson, '$.companyKey')} = ${key}`) : eq(applyRuns.jobId, l.jobId);
    return !this.db.select({ id: applyRuns.id }).from(applyRuns).where(and(eq(applyRuns.state, 'submitted'), sql`${safeExtract(applyRuns.fieldsJson, '$.host')} = ${host}`, same)).limit(1).get();
  }

  private record(l: Live, patch: Partial<RunJson>): void {
    l.json = { ...l.json, ...patch };
    this.db.update(applyRuns).set({ fieldsJson: JSON.stringify(l.json) }).where(eq(applyRuns.id, l.id)).run();
  }

  /** The origins loaded so far go on the row: a restart (no runner left to clear them) clears them on boot. */
  private syncOrigins(l: Live): void {
    const origins = this.gate.origins();
    if (origins.length !== (l.json.cleanup?.length ?? 0)) this.record(l, { cleanup: [...origins] }); // a copy: the gate's list keeps growing, and the stored one must not
  }

  private toConfirm(l: Live): void {
    this.syncOrigins(l);
    this.db.update(applyRuns).set({ state: 'confirm', reason: null }).where(eq(applyRuns.id, l.id)).run();
    this.confirming.set(l.id, l.runner);
    this.endLive(l);
    this.resetBrowser();
    this.changed();
  }

  /** I5: `submitted` first (onLeftInbox then finds no open run), then Applied with exactly one applied signal. */
  private markSubmitted(r: Row, json: RunJson): void {
    // A send is never cleared: its origins are dropped from the row.
    this.db.update(applyRuns).set({ state: 'submitted', reason: null, endedAt: new Date(this.now()), fieldsJson: JSON.stringify({ ...json, cleanup: undefined }) }).where(eq(applyRuns.id, r.id)).run();
    try {
      this.jobs.agentApplied(r.jobId, r.createdAt);
    } catch (e) {
      this.warn('applied-move', e);
    }
    // Profile, Saved answers: each saved answer this send carried is used once ("Used N times · last <company>").
    // A field carries the id of the saved answer it was filled from (whatever its source); an older record has only source 'saved', found by label.
    try {
      const company = this.jobs.detail(r.jobId).company ?? '';
      const ids = new Set(json.fields.flatMap((f) => (f.savedId === undefined ? [] : [f.savedId])));
      const labels = new Map(json.fields.filter((f) => f.source === 'saved' && f.savedId === undefined).map((f) => [savedKey(f.label), f.label]));
      for (const label of labels.values()) {
        const s = this.saved.find(label);
        if (s) ids.add(s.id);
      }
      for (const id of ids) {
        try {
          this.saved.used(id, company);
        } catch (e) {
          this.warn('saved-use', e); // one answer deleted meanwhile does not skip the others
        }
      }
    } catch (e) {
      this.warn('saved-use', e);
    }
    this.changed();
  }

  /** I18: the job left the Inbox (moved or archived): its open run closes job-moved. */
  private async onJobLeft(jobId: number): Promise<void> {
    const j = this.db.select().from(jobs).where(eq(jobs.id, jobId)).get();
    if (j && inInbox(j)) return; // moved back meanwhile
    const r = this.openRun(jobId);
    if (!r) return;
    if (this.live?.id === r.id) return this.live.runner.close('job-moved');
    // A run at confirm may have sent: it stays for the user's Yes or No (Yes then moves the job to Applied).
    if (r.state === 'confirm') return;
    this.end(r.id, r.state, 'job-moved');
    this.changed();
  }

  /** Frees the slot at once (nothing awaits the browser); the close runs on the chore chain; a close already in flight is joined (Runner.close returns it), so the next run starts after it (or the chore limit). */
  private freeSlot(l: Live): void {
    this.endLive(l);
    this.after('close', (stale) => l.runner.close('closed-by-you', stale));
  }

  private endLive(l: Live): void {
    clearTimeout(l.timer);
    l.ended.abort();
    this.unwatch(l);
    if (this.live === l) this.live = null;
  }

  /**
   * Queues `f` (a cleanup or a reset) on the one chain: chores run strictly one at a time, in order. A chore that fails is
   * logged and never blocks the next; the queue ticks after every chore, so it always moves on (final review R2: a cleanup
   * and a reset on the same Chrome at once left the cleanup hanging and the queue stuck).
   */
  private after(name: string, f: (stale: () => boolean) => Promise<void>): void {
    this.chores++;
    this.chain = this.chain
      .then(async () => {
        const gen = this.generation;
        const bound = this.opts.choreMs ?? CHORE_MS;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            this.generation++; // the chore's late side effects (stale() is true) stop at their next step
            this.log.warn({ event: 'chore-timeout', chore: name, boundMs: bound });
            // The browser's own close kills the Chrome this app launched, by its verified PID, after its 10 s bound.
            void this.browser.close().catch((e: unknown) => this.warn('chore-close', e));
            // A timed-out close leaves its run's origins on the row: clear them at the next free slot, not the next restart.
            // Not for a timed-out clear itself (it would re-queue forever and hold the queue).
            if (name !== 'clear') this.deferred.push(this.clearChore);
            resolve();
          }, bound);
        });
        try {
          await Promise.race([f(() => this.generation !== gen), late]);
        } finally {
          clearTimeout(timer);
        }
      })
      .catch((e: unknown) => this.warn('cleanup', e))
      .finally(() => {
        this.chores--;
        this.tick();
      });
  }

  /** I7: while stopped with no hand-back deciding, closes at max(stoppedAt, lastInput) + keepMin; else no timer. */
  private schedule(l: Live): void {
    clearTimeout(l.timer);
    l.armed = false;
    if (!l.stopped || l.handing) {
      l.closeAt = null;
      return;
    }
    l.closeAt = Math.max(l.stoppedAt, l.lastInput) + l.keepMin * this.minuteMs;
    l.armed = true;
    // Leaving `stopped` or the slot clears this timer.
    const timer = (l.timer = setTimeout(() => {
      // Armed until the close settles, or the cap: health reads `closing` while the page is still closing, but a wedged
      // Chrome must not hold it forever. A Keep it open meanwhile arms a newer timer, whose flag a late settle or the cap must not clear.
      const release = (): void => {
        clearTimeout(cap);
        if (l.timer === timer) l.armed = false;
      };
      const cap = setTimeout(release, CLOSE_SETTLE_CAP_MS);
      cap.unref();
      void l.runner.close('timed-out').catch((e: unknown) => this.warn('close-error', e)).finally(release);
    }, l.closeAt - this.now()));
  }

  /** Screencasts the run page, following it when it changes (a popup). */
  private watch(l: Live): void {
    const page = l.runner.page;
    if (!page || l.cast?.page === page || this.now() - l.polledAt > CAST_IDLE_MS) return;
    this.unwatch(l);
    const cdp = page.context().newCDPSession(page);
    l.cast = { page, cdp };
    cdp
      .then((s) =>
        startScreencast(s, (jpeg) => {
          if (this.live !== l || l.cast?.page !== page) return;
          if (this.now() - l.polledAt > CAST_IDLE_MS) return this.unwatch(l); // nobody is polling: no frame is kept or announced
          let u: URL | null = null;
          try {
            const parsed = new URL(page.url());
            // A page that did not load shows Chrome's own error page (`chrome-error://chromewebdata/`): no address a person knows, so none.
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') u = parsed;
          } catch {
            // a page with no URL (crashed) still shows its frame
          }
          l.frame = { jpeg, path: u?.pathname ?? '', host: u?.host ?? '' };
          this.changes.bump();
        }, CAST_GAP_MS),
      )
      .catch(() => undefined);
  }

  private unwatch(l: Live): void {
    void l.cast?.cdp.then((s) => s.detach()).catch(() => undefined);
    l.cast = undefined;
  }

  // --- rows ---

  private changed(): void {
    this.changes.bump();
    this.tick();
  }

  private row(id: number): Row {
    const r = this.db.select().from(applyRuns).where(eq(applyRuns.id, id)).get();
    if (!r) throw new NotFoundException(`Run ${id} not found`);
    return r;
  }

  /** The live run when it is `runId` (and in one of `states`); any other run is 409. */
  private slot(runId: number, states?: string[]): Live {
    const r = this.row(runId);
    const l = this.live;
    if (!l || l.id !== runId || (states && !states.includes(r.state))) throw new ConflictException('That run is not the current one.');
    return l;
  }

  /** The pos of a new queued run: before the first queued one, or after the last. */
  private queuedPos(db: Pick<typeof this.db, 'select'>, at: 'first' | 'last'): number {
    const m = db.select({ m: at === 'first' ? min(applyRuns.pos) : max(applyRuns.pos) }).from(applyRuns).where(eq(applyRuns.state, 'queued')).get()?.m ?? null;
    return at === 'first' ? (m ?? 1) - 1 : (m ?? 0) + 1;
  }

  private jobUrl(jobId: number): string | null {
    return this.db.select({ url: jobs.url }).from(jobs).where(eq(jobs.id, jobId)).get()?.url ?? null;
  }

  private openRun(jobId: number): Row | undefined {
    return this.db.select().from(applyRuns).where(and(eq(applyRuns.jobId, jobId), inArray(applyRuns.state, [...APPLY_OPEN_STATES]))).get();
  }

  /** Closes `id` with `reason` only while it is still in `from`. */
  private end(id: number, from: string, reason: ApplyReason): void {
    this.db.update(applyRuns).set({ state: 'closed', reason: this.endReason(from, this.row(id).reason, reason), endedAt: new Date(this.now()) }).where(and(eq(applyRuns.id, id), eq(applyRuns.state, from))).run();
  }

  /** A stopped run that found no Apply button or no page keeps that reason when it closes, whatever closes it ("Couldn't apply"). */
  private endReason(from: string, was: string | null, reason: ApplyReason): ApplyReason {
    return from === 'stopped' && noUsableApply({ reason: was }) ? (was as ApplyReason) : reason;
  }

  private json(r: Row): RunJson {
    return storedRun(r.fieldsJson) ?? { ...EMPTY };
  }

  private steps(r: Row): RunStep[] {
    return storedSteps(r.stepsJson);
  }

  private prof() {
    return this.db.select().from(profile).where(eq(profile.id, 1)).get()!;
  }

  private summaries(jobIds: number[]): Map<number, JobSummary> {
    return new Map(this.jobs.summariesOf(jobIds).map((j) => [j.id, j]));
  }

  private view(r: Row, sums: Map<number, JobSummary>): ApplyRunView & { control: 'agent' | 'user' } {
    const s = sums.get(r.jobId);
    const l = this.live?.id === r.id ? this.live : null;
    const steps = l?.steps ?? this.steps(r);
    return {
      id: r.id, jobId: r.jobId, company: s?.company ?? null, title: s?.title ?? null, score: s?.score ?? null,
      state: r.state as ApplyState, reason: r.reason as ApplyReason | null, turn: l?.turn ?? null, pos: r.state === 'queued' ? r.pos : null,
      filled: l ? l.runner.snapshot().filled : this.json(r).filled,
      // ponytail: the newest step's text is the row's line; the web adds page and start time. Upgrade path: a composed line.
      line: steps.at(-1)?.text ?? '',
      startedAt: r.startedAt?.toISOString() ?? null, endedAt: r.endedAt?.toISOString() ?? null,
      jobBack: !!s && inInbox(s),
      jobStatus: s?.status ?? null,
      jobArchived: !!s?.archived,
      control: l?.runner.control ?? 'agent',
      ...this.heldBy(r, s),
    };
  }

  /** A queued run the tick holds: its job's only applied signal is another job's pending "Did it go through?" (the tick's own test). */
  private heldBy(r: Row, s?: JobSummary): Pick<ApplyRunView, 'heldBy'> {
    const b = r.state === 'queued' ? definiteFirst([this.jobs.applyBlock(r.jobId), this.waitBlock(r)]) : null;
    if (!b?.pending) return {};
    return { heldBy: { company: (b.other === s?.blockedBy?.id ? s.blockedBy.company : this.jobs.ref(b.other)?.company) ?? null } };
  }

  private warn(event: string, e: unknown): void {
    this.log.warn({ event, error: e instanceof Error ? e.name : typeof e });
  }
}
