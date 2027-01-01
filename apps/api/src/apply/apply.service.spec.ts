import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewInfo, AnswerInput, ApplyReason, ApplyTurn, Question } from '@jh/shared';
import type { z } from 'zod';
import type { Models } from '../ai/models';
import { putCareer } from '../career/state';
import { applyRuns, jobs, profile, ratingEvents, resumes, runs, savedAnswers, skillMatches, statusEvents } from '../db/schema';
import { makeFixture, scoreOut, seedRun, type Fixture } from '../jobs/test-helpers';
import { ProfileService } from '../profile/profile.service';
import { ApplyService, basicsOf, urlRefused, type ApplyOpts, type Runner } from './apply.service';
import { GreenhouseViewer } from '../integrations/greenhouse-viewer';
import { GREENHOUSE_COPY, IntegrationsService } from '../integrations/integrations.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import type { Gate } from './gate';
import { ApplyRunner, AttachError, type RunnerOpts } from './runner';
import { SavedAnswers } from '../fill/saved-answers';

/** A runner that only talks to its host: each test drives the states through `o.host`. */
class FakeRunner {
  readonly calls: string[] = [];
  control: 'agent' | 'user' = 'agent';
  page = undefined;
  onInput?: () => void;
  questions: Question[] = [];
  /** Ends the agent's current step (run or hand-back) with an error, as a thrown step would; `finish` ends it quietly. */
  fail: (e: unknown) => void = () => undefined;
  finish: () => void = () => undefined;
  /** As the real runner: a hand-back's step ends when Stop aborts it (A2). */
  settleOnStop = false;
  /** As the real runner after a user send under control: a close asks "Did it go through?" instead of closing (p16). */
  maybeSent = false;
  /** As the real runner's maybe-sent stop (runner.ts:741): stop() lands in confirm. */
  stopToConfirm = false;
  /** As the real runner's stop() during a close in flight (runner.ts:740): nothing happens. */
  stopNoop = false;
  /** stop() rejects before it changes anything (a browser that is gone). */
  stopThrows = false;
  /** A browser close that never settles. */
  closeHangs = false;
  constructor(readonly o: RunnerOpts, readonly log: string[], readonly n: number) {}
  private step(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.fail = reject;
      this.finish = resolve;
    });
  }
  private note(c: string) {
    this.calls.push(c);
    this.log.push(`${this.n} ${c}`);
  }
  opening = false;
  /** A reopen's load stays out until `loaded`. */
  holdOpen = false;
  loaded: () => void = () => undefined;
  /** What `run` was given. */
  url = '';
  formBefore?: boolean;
  async run(url: string, o: { reopen?: boolean; formBefore?: boolean } = {}): Promise<void> {
    this.url = url;
    this.formBefore = o.formBefore;
    this.note(o.reopen ? 'run reopen' : 'run');
    await this.o.context();
    // As the real runner's reopen: the page loads, then it is stopped under the person's control; no step runs.
    if (o.reopen) {
      this.opening = true;
      if (this.holdOpen) await new Promise<void>((r) => (this.loaded = r));
      this.opening = false;
      this.control = 'user';
      return this.o.host.setState('stopped', { reason: 'by-you' });
    }
    this.o.host.setState('running');
    return this.step();
  }
  async stop(): Promise<void> {
    this.note('stop');
    if (this.stopThrows) throw new Error('browser gone');
    if (this.stopNoop) return;
    if (this.stopToConfirm) return this.o.host.setState('confirm');
    this.o.host.setState('stopped', { reason: 'by-you' });
    if (this.settleOnStop) this.finish();
  }
  /** As the real runner, a repeat close returns the close in flight (runner.close); `holdClose` keeps one in flight until `releaseClose`. */
  private closeRun?: Promise<void>;
  holdClose = false;
  /** A maybe-sent close's move to confirm: held until `releaseConfirm`. */
  private confirmRun?: Promise<void>;
  private confirmPending = false;
  // Not modelled: a stop()-initiated confirm (`stopToConfirm`) has no pending window here, where the real runner's toConfirm joins a close during it. The real-runner test below covers the guard.
  holdConfirm = false;
  releaseConfirm: () => void = () => undefined;
  releaseClose: () => void = () => undefined;
  async close(r: ApplyReason): Promise<void> {
    if (this.confirmPending && r !== 'not-sent') return this.confirmRun; // as the real runner: a move to confirm in flight is not turned into a close; once it landed, a close is a full close
    if (this.closeRun) return this.closeRun;
    this.note(`close ${r}`);
    if (this.closeHangs) return new Promise<void>(() => undefined);
    if (this.maybeSent && !this.confirmRun) { // a close once the move to confirm began is a full close, as the real runner's
      this.confirmPending = true;
      return (this.confirmRun = (async () => {
        if (this.holdConfirm) await new Promise<void>((resolve) => (this.releaseConfirm = resolve));
        this.o.host.setState('confirm');
        this.confirmPending = false;
      })());
    }
    return (this.closeRun = (async () => {
      if (this.holdClose) await new Promise<void>((resolve) => (this.releaseClose = resolve));
      this.o.host.closed(r);
    })());
  }
  async takeOver(): Promise<void> {
    this.note('take');
    this.control = 'user';
  }
  async handBack(): Promise<void> {
    this.note('handBack');
    this.control = 'agent';
    return this.step();
  }
  async input(): Promise<void> {
    this.note('input');
    this.onInput?.();
  }
  reloading = false;
  async reload(): Promise<void> {
    this.note('reload');
    this.onInput?.();
  }
  answer(a: z.infer<typeof AnswerInput>, remember: (label: string, value: string, essay: boolean) => void): void {
    const q = this.questions.find((x) => x.fieldId === a.fieldId);
    if (!q) throw new ConflictException('That field is not asked.');
    if (a.remember && a.value !== undefined) remember(q.label, a.value, q.reason === 'essay');
  }
  drafted = true;
  async draftAgain(fieldId: string, mine?: string): Promise<boolean> {
    this.note(mine === undefined ? `draft ${fieldId}` : `draft ${fieldId} mine=${mine}`);
    return this.drafted;
  }
  approve(): void {
    this.note('approve');
  }
  /** An attach holds `attaching` until `done` (`finishAttach`) or fails with `attachFails`; `got` is what it was given. */
  attaching = false;
  attachFails: 'no-ask' | 'busy' | 'page-changed' | null = null;
  attachResult: 'taken' | { refused: string } = 'taken';
  got: { name: string; mimeType: string; buffer: Buffer; saved: boolean; signal: AbortSignal } | null = null;
  finishAttach: () => void = () => undefined;
  ask: unknown = null;
  async attach(file: { name: string; mimeType: string; buffer: Buffer; saved: boolean }, signal: AbortSignal): Promise<'taken' | { refused: string }> {
    if (this.attachFails) throw new AttachError(this.attachFails);
    this.got = { ...file, signal };
    this.attaching = true;
    await new Promise<void>((r) => (this.finishAttach = r));
    this.attaching = false;
    return this.attachResult;
  }
  review: ReviewInfo | null = null;
  liveUrl: string | null = null;
  snapshot() {
    return { questions: this.questions, review: this.review, stepOf: null, page: 1, host: null, filled: false, ask: this.ask, url: this.liveUrl };
  }
}

let f: Fixture;
let svc: ApplyService;
let runners: FakeRunner[];
let log: string[];
let ctxFails: boolean;
/** The fake Chrome's context never answers (a frozen Chrome). */
let ctxHangs: boolean;
/** The fake Chrome's context answers only once this settles. */
let ctxHold: Promise<void> | null;
/** The fake Chrome's newPage and clearCookies answer only once this settles. */
let answerHold: Promise<void> | null;
/** The fake Chrome's cookies, the names it was told to add and to clear, and its pages still open and ever opened. */
let jar: { name: string; value: string; domain: string; path: string; expires: number }[];
let added: string[];
let clearedCookies: string[];
let pages: { open: number; ever: number };
/** What the gate reports as loaded, and what the fake Chrome was told to clear (S5). */
let origins: string[];
let cleared: string[];
/** R2: with `slow`, a clear and a browser close each take a moment; `most` is the most that ever ran at once. */
let slow = false;
/** C2: replaces the fake browser's close (each call counted in `closes`). */
let closeHook: (() => Promise<void>) | null = null;
let closes = 0;
let busy = 0;
let most = 0;
const slowly = async (): Promise<void> => {
  if (!slow) return;
  most = Math.max(most, ++busy);
  await new Promise((r) => setTimeout(r, 15));
  busy--;
};
const opts: ApplyOpts = { cfg: { home: '', port: 3430, fakeReader: false } };

/** A browser context that only takes cookies and Storage.clearDataForOrigin: each origin is noted in `cleared` and the log. */
const fakeCtx = () => ({
  newPage: async () => {
    pages.ever++;
    await answerHold;
    pages.open++;
    return { close: async () => void pages.open-- };
  },
  newCDPSession: async () => ({ send: async (_m: string, p: { origin: string }) => (await slowly(), void (cleared.push(p.origin), log.push(`clear ${p.origin}`))) }),
  cookies: async () => jar,
  addCookies: async (cs: { name: string }[]) => void added.push(...cs.map((c) => c.name)),
  clearCookies: async (c: { name: string }) => (clearedCookies.push(c.name), await answerHold),
}) as never;

const build = (o: Partial<ApplyOpts> = {}) => {
  const s = new ApplyService(
    f.handle, f.svc, new ProfileService(f.handle, {} as never, f.home), new SavedAnswers(f.handle),
    { context: async () => (ctxHold ? ctxHold.then(fakeCtx) : ctxHangs ? new Promise<never>(() => undefined) : ctxFails ? Promise.reject(new Error('no chrome')) : fakeCtx()), close: () => (closeHook ? closeHook() : slowly()) }, { origins: () => origins } as unknown as Gate, {} as Models, () => Date.now(),
    { ...opts, cfg: { ...opts.cfg, home: f.home }, runner: (ro) => {
      const r = new FakeRunner(ro, log, runners.length + 1);
      runners.push(r);
      return r as unknown as Runner;
    }, ...o },
  );
  s.onModuleInit();
  return s;
};

beforeEach(async () => {
  f = await makeFixture();
  // One clock for both services (the jobs fixture's is fixed): signals and runs are compared by time.
  Object.defineProperty(f.clock, 't', { get: () => Date.now(), set: () => undefined });
  runners = [];
  log = [];
  ctxFails = false;
  ctxHangs = false;
  ctxHold = null;
  answerHold = null;
  jar = [];
  added = [];
  clearedCookies = [];
  pages = { open: 0, ever: 0 };
  origins = [];
  cleared = [];
  slow = false;
  closeHook = null;
  closes = 0;
  busy = 0;
  most = 0;
  f.handle.db.update(profile).set({ applyJson: JSON.stringify({ basicsConfirmed: true }), applyEnabled: true }).where(eq(profile.id, 1)).run();
  svc = build();
});
afterEach(() => {
  svc.onModuleDestroy();
  vi.useRealTimers();
  f.cleanup();
});

/** An Inbox job (ingested). */
const job = (url = `https://acme.example/jobs/${Math.random().toString(36).slice(2)}`) => {
  const id = f.svc.create([url], false).created[0].id;
  f.svc.markIngested(id);
  return id;
};
const run = (id: number) => f.handle.db.select().from(applyRuns).where(eq(applyRuns.id, id)).get()!;
const runsOf = (jobId: number) => f.handle.db.select().from(applyRuns).where(eq(applyRuns.jobId, jobId)).all();
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};
const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!ok()) throw new Error(`not reached: ${what}`);
};
const host = (n: number) => runners[n - 1].o.host;
const conflict = (f: () => unknown) => expect(f).toThrow(ConflictException);

describe('the slot (I4)', () => {
  it('enqueue 3, stop 1: one slot; the next starts only after the stopped run closes', async () => {
    const ids = [job(), job(), job()];
    const { queued } = svc.enqueue(ids);
    expect(queued).toHaveLength(3);
    await flush();
    expect(runners).toHaveLength(1);
    expect(run(queued[0].runId).state).toBe('running');
    expect([run(queued[1].runId).state, run(queued[2].runId).state]).toEqual(['queued', 'queued']);
    await svc.stop(queued[0].runId);
    expect(run(queued[0].runId)).toMatchObject({ state: 'stopped', reason: 'by-you' });
    await flush();
    expect(runners).toHaveLength(1); // a stopped run still holds the slot
    await svc.stop(queued[0].runId); // Stop on a stopped run closes it
    expect(run(queued[0].runId)).toMatchObject({ state: 'closed', reason: 'closed-by-you' });
    await flush();
    expect(runners).toHaveLength(2);
    expect(run(queued[1].runId).state).toBe('running');
    expect(run(queued[2].runId).state).toBe('queued');
  });

  it('takes the best fit first, a job shown as matching by its score as it stands, an unscored one last', () => {
    f.handle.db.update(profile).set({ resumeText: 'cv' }).run();
    const [none, low, matching, high] = [job(), job(), job(), job()];
    for (const [id, score] of [[low, 3], [matching, 7], [high, 9]]) seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(score) });
    f.handle.db.insert(skillMatches).values({ jobId: matching, state: 'queued' }).run();
    expect(f.svc.summariesOf([matching])[0]).toMatchObject({ score: null, matching: true });
    expect(svc.enqueue([none, low, matching, high]).queued.map((q) => q.jobId)).toEqual([high, matching, low, none]);
  });

  it('confirm does not block: a confirm row and the next queued starts', async () => {
    const { queued } = svc.enqueue([job(), job()]);
    await flush();
    host(1).setState('confirm');
    await flush();
    expect(run(queued[0].runId).state).toBe('confirm');
    expect(runners).toHaveLength(2);
    expect(run(queued[1].runId).state).toBe('running');
    expect(svc.summary().finished.map((r) => r.state)).toEqual(['confirm']);
    expect(svc.summary().needsYou).toBe(1);
  });

  it('a paused queue starts nothing; resume starts the next', async () => {
    svc.setPaused(true);
    const { queued } = svc.enqueue([job()]);
    await flush();
    expect(run(queued[0].runId).state).toBe('queued');
    expect(svc.summary().paused).toBe(true);
    svc.setPaused(false);
    await flush();
    expect(run(queued[0].runId).state).toBe('running');
  });

  it('Chrome that does not start closes the run browser; another error closes it crash; a crash mid-release asks', async () => {
    ctxFails = true;
    const a = svc.enqueue([job()]).queued[0].runId;
    await until(() => run(a).state === 'closed', 'closed');
    expect(run(a).reason).toBe('browser');
    ctxFails = false;
    const [b, c] = svc.enqueue([job(), job()]).queued.map((q) => q.runId);
    await flush();
    runners[1].fail(new Error('page closed'));
    await flush();
    expect(run(b)).toMatchObject({ state: 'closed', reason: 'crash' });
    runners[2].o.host.commitSubmitting();
    expect(run(c).state).toBe('submitting');
    runners[2].fail(new Error('page closed'));
    await flush();
    expect(run(c).state).toBe('confirm');
  });

  it('a refusal from the runner closes nothing; a confirm run whose step fails later stays at confirm', async () => {
    const [a, b] = svc.enqueue([job(), job()]).queued.map((q) => q.runId);
    await flush();
    host(1).setState('confirm');
    await flush();
    runners[0].fail(new Error('late'));
    await flush();
    expect(run(a).state).toBe('confirm');
    expect(runners[0].calls).not.toContain('close crash');
    expect(run(b).state).toBe('running');
    expect(svc.summary().now?.control).toBe('agent');
    await svc.control(b, true);
    expect(svc.summary().now?.control).toBe('user'); // the Now row's pill reads it (task 19 fix round 1)
    expect(svc.summary().finished.find((r) => r.id === a)?.control).toBe('agent');
    await svc.control(b, false);
    runners[1].fail(new ConflictException('Nothing to hand back.'));
    await flush();
    expect(run(b).state).toBe('running');
    expect(runners[1].calls).not.toContain('close crash');
  });

  it('Run next puts a queued run first; it starts before the earlier ones', async () => {
    const { queued } = svc.enqueue([job(), job(), job()]);
    await flush();
    svc.next(queued[2].runId);
    expect(svc.summary().queue.map((r) => r.id)).toEqual([queued[2].runId, queued[1].runId]);
    await svc.stop(queued[0].runId);
    await svc.close(queued[0].runId);
    await flush();
    expect(run(queued[2].runId).state).toBe('running');
    conflict(() => svc.next(queued[2].runId));
  });
});

describe('fix round 1', () => {
  it('a queued head that left the Inbox is closed without a second start (setPaused path)', async () => {
    svc.setPaused(true);
    const ids = [job(), job(), job()];
    const { queued } = svc.enqueue(ids);
    f.handle.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, ids[0])).run();
    expect(() => svc.setPaused(false)).not.toThrow();
    await flush();
    expect(queued.map((q) => run(q.runId).state)).toEqual(['closed', 'running', 'queued']);
    expect(runners).toHaveLength(1);
  });

  it('the same through the interval tick', async () => {
    svc.onModuleDestroy();
    svc = build({ tickMs: 10 });
    svc.setPaused(true);
    const ids = [job(), job(), job()];
    const { queued } = svc.enqueue(ids);
    f.handle.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, ids[0])).run();
    const errors: unknown[] = [];
    const onErr = (e: unknown) => errors.push(e);
    process.on('uncaughtException', onErr);
    try {
      f.handle.db.update(profile).set({ applyPaused: false }).where(eq(profile.id, 1)).run(); // no hook: only the interval sees it
      await until(() => run(queued[1].runId).state === 'running', 'second running');
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      process.off('uncaughtException', onErr);
    }
    expect(errors).toEqual([]);
    expect(queued.map((q) => run(q.runId).state)).toEqual(['closed', 'running', 'queued']);
  });

  it('a run at confirm stays open when the job moves by hand; Yes then moves it to Applied with exactly one applied signal', async () => {
    const signals = (jobId: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, jobId)).all().map((r) => r.kind).sort();
    const [a, b, c] = [job(), job(), job()];
    svc.enqueue([a, b]);
    await flush();
    host(1).setState('confirm');
    await flush();
    host(2).setState('confirm');
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned' }); // Pass by hand: its pass signal
    f.svc.setStatus(b, 'applied', 'user'); // I applied by hand: its one signal
    svc.enqueue([c]);
    await flush();
    host(3).setState('confirm');
    f.svc.setStatus(c, 'applied', 'user');
    f.svc.setStatus(c, 'done', 'user', { outcome: 'Rejected' }); // I applied, then Done
    await flush();
    const ids = svc.summary().finished.map((r) => r.id).sort();
    expect(ids.map((id) => run(id).state)).toEqual(['confirm', 'confirm', 'confirm']);
    for (const id of ids) svc.confirm(id, true);
    const st = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!.status;
    expect([st(a), st(b), st(c)]).toEqual(['applied', 'applied', 'applied']);
    expect([signals(a), signals(b), signals(c)]).toEqual([['applied'], ['applied'], ['applied']]);
  });
});

describe('enqueue and remove (I9)', () => {
  it('refuses with 409 until the application details are confirmed (X2); nothing is queued', () => {
    f.handle.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Ada' }) }).where(eq(profile.id, 1)).run();
    const id = job();
    expect(() => svc.enqueue([id])).toThrow(new ConflictException('Confirm your application details first.'));
    expect(runsOf(id)).toEqual([]);
  });

  it('a corrupt stored application record is refused with none of its content', () => {
    const id = job();
    f.handle.db.update(profile).set({ applyEnabled: true, applyJson: 'SECRET@mail.example' }).where(eq(profile.id, 1)).run();
    expect(() => svc.enqueue([id])).toThrow(new Error('The stored application details cannot be read.'));
  });

  it('enqueue twice ignored: a job with an open run is skipped, also while it waits at confirm', async () => {
    const a = job();
    const first = svc.enqueue([a, a]);
    expect(first.queued).toHaveLength(1);
    expect(svc.enqueue([a])).toEqual({ queued: [], skipped: [{ id: a, why: 'open' }] });
    await flush();
    host(1).setState('confirm');
    expect(svc.enqueue([a]).skipped).toEqual([{ id: a, why: 'open' }]);
    expect(runsOf(a)).toHaveLength(1);
  });

  it('skips a job not in the Inbox, without a link or archived', () => {
    const done = job();
    f.svc.setStatus(done, 'done', 'user', { outcome: 'Abandoned' });
    const arch = job();
    f.svc.patch(arch, { archived: true });
    const raw = f.svc.create(['https://acme.example/raw'], false).created[0].id; // never read: not in the Inbox
    const r = svc.enqueue([done, arch, raw, 999]);
    expect(r.queued).toEqual([]);
    expect(r.skipped.map((s) => s.why)).toEqual(['not-in-inbox', 'not-in-inbox', 'not-in-inbox', 'not-in-inbox']);
    const blank = job();
    f.handle.db.update(jobs).set({ url: '' }).where(eq(jobs.id, blank)).run();
    expect(svc.enqueue([blank]).skipped).toEqual([{ id: blank, why: 'no-url' }]);
  });

  it('remove race -> 409: a run already starting is not removed; a queued one closes removed', async () => {
    const { queued } = svc.enqueue([job(), job()]);
    await flush();
    conflict(() => svc.remove(queued[0].runId));
    expect(run(queued[0].runId).state).toBe('running');
    svc.remove(queued[1].runId);
    expect(run(queued[1].runId)).toMatchObject({ state: 'closed', reason: 'removed' });
    conflict(() => svc.remove(queued[1].runId));
    expect(() => svc.remove(12345)).toThrow(NotFoundException);
  });

  it('carries the post\'s line aimed at applicants to the review', async () => {
    const id = job();
    const aiLine = { kind: 'word' as const, quote: 'Please mention the word PANGOLIN when applying.' };
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], aiLine } });
    const { runId } = svc.enqueue([id]).queued[0];
    expect(svc.detail(runId).postLine).toEqual(aiLine);
  });

  it('returns to Inbox when run ends unsent: applying while open, absent once closed', async () => {
    const a = job();
    svc.setPaused(true);
    const { runId } = svc.enqueue([a]).queued[0];
    expect(f.svc.list().jobs.find((j) => j.id === a)?.applying).toEqual({ runId, state: 'queued' });
    svc.setPaused(false);
    await flush();
    expect(f.svc.list().jobs.find((j) => j.id === a)?.applying).toEqual({ runId, state: 'running' });
    host(1).step({ kind: 'ok', text: 'Opened acme.example' });
    expect(svc.summary().now).toMatchObject({ id: runId, line: 'Opened acme.example' });
    expect((await svc.frame(-1))?.runId).toBe(runId);
    await svc.stop(runId);
    await svc.close(runId);
    expect(f.svc.list().jobs.find((j) => j.id === a)?.applying).toBeUndefined();
    expect(svc.summary().finished[0]).toMatchObject({ id: runId, reason: 'closed-by-you', jobBack: true, line: 'Opened acme.example' });
    expect(svc.detail(runId).steps).toMatchObject([{ kind: 'ok', text: 'Opened acme.example' }]);
    expect((await svc.frame(-1))?.runId).toBeNull();
    // Finished lists the last 7 days only.
    f.handle.db.update(applyRuns).set({ endedAt: new Date(Date.now() - 8 * 24 * 3600_000) }).where(eq(applyRuns.id, runId)).run();
    expect(svc.summary().finished).toEqual([]);
  });

  it('first application to an employer: by the company and the host of a submitted run (Q-C)', async () => {
    const parse = (companyName: string, positionTitle = 'Engineer') => ({ companyName, positionTitle, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] });
    const [a, b, c] = [job(), job(), job()];
    seedRun(f, { jobId: a, kind: 'read', state: 'done', output: parse('Acme Corp') });
    seedRun(f, { jobId: b, kind: 'read', state: 'done', output: parse('Acme Corp', 'Designer') }); // another role: the same role would be a copy of the applied job
    seedRun(f, { jobId: c, kind: 'read', state: 'done', output: parse('Other Inc') });
    const [ra] = svc.enqueue([a]).queued.map((q) => q.runId);
    await flush();
    host(1).record({ host: 'boards.example' });
    host(1).submitted(Buffer.from('j'), '');
    await flush();
    expect(run(ra).state).toBe('submitted');
    svc.enqueue([b, c]);
    await flush();
    expect([host(2).firstForEmployer('boards.example'), host(2).firstForEmployer('other.example')]).toEqual([false, true]);
    await svc.stop(run(ra + 1).id);
    await svc.close(ra + 1);
    await flush();
    expect(host(3).firstForEmployer('boards.example')).toBe(true);
  });

  it('the host reads the profile: details, resume file and text, the stop policy, the review scope (on every call)', async () => {
    f.handle.db.update(profile).set({ applyJson: JSON.stringify({ email: 'a@b.co', basicsConfirmed: true }), resumeFile: 'cv.pdf', resumeText: 'Ada', applyStop: 'always' }).where(eq(profile.id, 1)).run();
    mkdirSync(join(f.home, 'resume'), { recursive: true });
    writeFileSync(join(f.home, 'resume', 'cv.pdf'), '%PDF-cv');
    svc.enqueue([job()]);
    await flush();
    expect(host(1).profile()).toEqual({ details: { email: 'a@b.co', basicsConfirmed: true }, resume: { name: 'cv.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-cv') }, resumeName: 'cv.pdf', resumeSource: 'uploaded', resumeText: 'Ada', stop: 'always', reviewAt: 'page', toolCalls: 8 });
    f.handle.db.update(profile).set({ applyReviewAt: 'end' }).where(eq(profile.id, 1)).run();
    expect(host(1).profile().reviewAt).toBe('end');
    f.handle.db.update(profile).set({ toolCalls: 23 }).where(eq(profile.id, 1)).run();
    expect(host(1).profile().toolCalls).toBe(23);
    f.handle.db.update(profile).set({ applyJson: 'SECRET@mail.example' }).where(eq(profile.id, 1)).run();
    expect(() => host(1).profile()).toThrow(new Error('The stored application details cannot be read.'));
  });
});

describe('a send (I5)', () => {
  const applied = (jobId: number) => f.handle.db.select().from(ratingEvents).where(and(eq(ratingEvents.jobId, jobId), eq(ratingEvents.kind, 'applied'))).all();
  const jobRow = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!;

  it('submitted writes exactly one applied signal, the follow-up and the screenshot; the pages close before the next run', async () => {
    const a = job();
    const b = job();
    const { queued } = svc.enqueue([a, b]);
    await flush();
    host(1).record({ host: 'acme.example', pages: 2, fields: [{ page: 1, label: 'Email', value: 'x@y.z', source: 'profile' }] });
    host(1).submitted(Buffer.from('jpeg'), 'Thank you for applying');
    expect(run(queued[0].runId).state).toBe('submitted');
    await flush();
    expect(applied(a)).toHaveLength(1);
    expect(jobRow(a)).toMatchObject({ status: 'applied' });
    expect(jobRow(a).followUpOn).not.toBeNull();
    expect(existsSync(join(f.home, 'apply', `${queued[0].runId}.jpg`))).toBe(true);
    expect(svc.screenshot(queued[0].runId).toString()).toBe('jpeg');
    expect(() => svc.screenshot(queued[1].runId)).toThrow(NotFoundException);
    // The submitted run's pages closed (its runner told), and only then the next run started.
    expect(log.indexOf('1 close closed-by-you')).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('1 close closed-by-you')).toBeLessThan(log.indexOf('2 run'));
    expect(f.svc.detail(a).applyRecords).toMatchObject([{ runId: queued[0].runId, record: { host: 'acme.example', pages: 2, confirmation: 'Thank you for applying' } }]);
    expect(f.svc.list().jobs.find((j) => j.id === a)?.applying).toBeUndefined();
  });

  it('Yes at confirm moves the job to Applied with one signal; No closes not-sent', async () => {
    const [a, b] = [job(), job()];
    const { queued } = svc.enqueue([a, b]);
    await flush();
    host(1).setState('confirm');
    await flush();
    host(2).setState('confirm');
    svc.confirm(queued[0].runId, true);
    expect(run(queued[0].runId).state).toBe('submitted');
    expect(applied(a)).toHaveLength(1);
    expect(jobRow(a).status).toBe('applied');
    svc.confirm(queued[1].runId, false);
    expect(run(queued[1].runId)).toMatchObject({ state: 'closed', reason: 'not-sent' });
    expect(applied(b)).toHaveLength(0);
    expect(jobRow(b).status).toBe('ingested');
    conflict(() => svc.confirm(queued[1].runId, true));
  });

  it('No at confirm clears only once the slot is free, before the next run starts', async () => {
    const { queued } = svc.enqueue([job(), job(), job()]);
    await flush();
    host(1).setState('confirm');
    await flush();
    expect(run(queued[1].runId).state).toBe('running'); // run 2 holds the slot
    svc.confirm(queued[0].runId, false);
    await flush();
    expect(run(queued[0].runId)).toMatchObject({ state: 'closed', reason: 'not-sent' }); // back in the Inbox at once
    expect(runners[0].calls).not.toContain('close not-sent'); // run 2's site storage is not cleared under it
    await svc.stop(queued[1].runId);
    await svc.close(queued[1].runId);
    await flush();
    expect(runners[0].calls).toContain('close not-sent');
    expect(log.indexOf('1 close not-sent')).toBeLessThan(log.indexOf('3 run'));
  });

  it('a send counts each saved answer it carried once (submitted and Yes); No and the answers it did not carry count nothing', async () => {
    const saved = new SavedAnswers(f.handle);
    saved.remember('Years of TypeScript?', '6', { essay: false });
    saved.remember('Notice period?', '2 weeks', { essay: false });
    saved.remember('Unused?', 'x', { essay: false });
    const uses = () => Object.fromEntries(saved.list().map((s) => [s.question, s.uses]));
    const fields = [
      { page: 1, label: 'Years of TypeScript?', value: '6', source: 'saved' as const },
      { page: 2, label: 'Years of  typescript', value: '6', source: 'saved' as const }, // the same key on a later page: one use
      { page: 2, label: 'Notice period?', value: '2 weeks', source: 'saved' as const },
      { page: 2, label: 'Unused?', value: 'typed', source: 'typed' as const }, // not filled from the saved answer
    ];
    const { queued } = svc.enqueue([job(), job(), job()]);
    await flush();
    host(1).record({ host: 'acme.example', pages: 2, fields });
    host(1).submitted(Buffer.from('jpeg'), 'Thank you for applying');
    expect(uses()).toEqual({ 'Years of TypeScript?': 1, 'Notice period?': 1, 'Unused?': 0 });
    await until(() => run(queued[1].runId).state === 'running', 'run 2');
    host(2).record({ host: 'acme.example', pages: 1, fields: fields.slice(0, 1) });
    host(2).setState('confirm');
    await until(() => run(queued[2].runId).state === 'running', 'run 3');
    host(3).record({ host: 'acme.example', pages: 1, fields: fields.slice(2, 3) });
    host(3).setState('confirm');
    svc.confirm(queued[2].runId, false);
    expect(uses()).toEqual({ 'Years of TypeScript?': 1, 'Notice period?': 1, 'Unused?': 0 });
    svc.confirm(queued[1].runId, true);
    expect(uses()).toEqual({ 'Years of TypeScript?': 2, 'Notice period?': 1, 'Unused?': 0 });
  });

  it('a send counts a saved answer by the id its field carries (AI-named guess, saved pay), once however many fields, and an old record by label; a guess without an id counts nothing', async () => {
    const saved = new SavedAnswers(f.handle);
    for (const [q, a] of [['Pay?', '100'], ['Spouse name?', 'Sam'], ['Notice?', '2w'], ['Old?', 'x'], ['Guessed?', 'y'], ['Gone?', 'z']]) saved.remember(q, a, { essay: false });
    const id = (q: string) => saved.list().find((s) => s.question === q)!.id;
    const gone = id('Gone?');
    const uses = () => Object.fromEntries(saved.list().map((s) => [s.question, s.uses]));
    const fields = [
      { page: 1, label: 'Gone', value: 'z', source: 'guess' as const, savedId: gone },
      { page: 1, label: 'Salary expectations', value: '100', source: 'asked' as const, savedId: id('Pay?') },
      { page: 1, label: 'Spouse full name', value: 'Sam', source: 'guess' as const, savedId: id('Spouse name?') },
      { page: 2, label: 'Spouse name again', value: 'Sam', source: 'guess' as const, savedId: id('Spouse name?') }, // same answer on two fields: one use
      { page: 2, label: 'Notice?', value: '2w', source: 'saved' as const, savedId: id('Notice?') },
      { page: 2, label: 'Notice?', value: '2w', source: 'saved' as const }, // the same answer, an old-style entry: still one use
      { page: 2, label: 'Old?', value: 'x', source: 'saved' as const }, // an old record: by label
      { page: 2, label: 'Guessed?', value: 'y', source: 'guess' as const }, // a plain guess: nothing
    ];
    saved.remove(gone); // deleted meanwhile: the others still count
    const { queued } = svc.enqueue([job()]);
    await flush();
    host(1).record({ host: 'acme.example', pages: 2, fields });
    host(1).submitted(Buffer.from('jpeg'), 'Thank you for applying');
    expect(queued).toHaveLength(1);
    expect(uses()).toEqual({ 'Pay?': 1, 'Spouse name?': 1, 'Notice?': 1, 'Old?': 1, 'Guessed?': 0 });
  });

  it('No at confirm with the slot free clears at once', async () => {
    const { queued } = svc.enqueue([job()]);
    await flush();
    host(1).setState('confirm');
    svc.confirm(queued[0].runId, false);
    await flush();
    expect(runners[0].calls).toContain('close not-sent');
  });
});

describe('host include list', () => {
  it('reads the Reports row include list, and is empty with no row', async () => {
    svc.enqueue([job()]);
    await flush();
    const host = runners[0].o.host;
    expect(host.include()).toEqual([]);
    f.handle.sqlite.prepare("insert into mcp_servers (name, kind, config_json, enabled, features_json, created_at) values ('Reports', 'reports', ?, 1, '[\"essay\"]', 1)").run(JSON.stringify({ bin: '/x', root: '/r', include: ['atlas', 'notes'] }));
    expect(host.include()).toEqual(['r/atlas', 'r/notes']);
    f.handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ bin: '/x', roots: [{ root: '/h/reports', include: ['atlas'] }, { root: '/h/cents', include: ['essays'] }] }));
    expect(host.include()).toEqual(['reports/atlas', 'cents/essays']);
  });
});

describe('answers (I6)', () => {
  const q = (fieldId: string, label: string, kind: Question['kind']): Question => ({ fieldId, label, kind, options: [], required: true, reason: kind === 'essay' ? 'essay' : 'required', context: null, draft: null, rememberable: true, placeholder: null, lookups: 0, folders: [] });

  it('answer with remember upserts; without remember nothing is kept', async () => {
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    runners[0].questions = [q('f1', 'Notice period?', 'text'), q('f2', 'Desired start', 'text')];
    svc.answer(runId, { fieldId: 'f1', value: '2 weeks', remember: true });
    svc.answer(runId, { fieldId: 'f2', value: 'May' });
    svc.answer(runId, { fieldId: 'f1', value: '3 weeks', remember: true });
    expect(f.handle.db.select().from(savedAnswers).all()).toMatchObject([{ question: 'Notice period?', answer: '3 weeks' }]);
  });

  it('essay answer never saved, even with Remember', async () => {
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    runners[0].questions = [q('f1', 'Why us?', 'essay')];
    svc.answer(runId, { fieldId: 'f1', value: 'Because.', remember: true });
    expect(f.handle.db.select().from(savedAnswers).all()).toEqual([]);
  });

  it('Draft again passes your edit to the current run and returns its drafted answer', async () => {
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    expect(await svc.draftAgain(runId, 'f1')).toBe(true);
    runners[0].drafted = false;
    expect(await svc.draftAgain(runId, 'f1', 'My own words')).toBe(false);
    expect(runners[0].calls.filter((c) => c.startsWith('draft'))).toEqual(['draft f1', 'draft f1 mine=My own words']);
  });

  // Another tab may have sent the page a person is still looking at: their OK must not send the next one unseen.
  it('an OK that names the page it checked is 409 once another page waits, and nothing is approved', async () => {
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    const page = (n: number): ReviewInfo => ({ page: n, final: false, reason: 'always', unread: [], answered: 0, guessed: 0, fields: [], sentBefore: [] });
    runners[0].review = page(1);
    const seen = svc.detail(runId).review?.key;
    expect(seen).toBeTruthy();
    runners[0].review = page(2);
    expect(svc.detail(runId).review?.key).not.toBe(seen);
    expect(() => svc.approve(runId, seen)).toThrow('The page changed. Check it again.');
    runners[0].review = null;
    expect(() => svc.approve(runId, seen)).toThrow('The page changed. Check it again.');
    expect(runners[0].calls).not.toContain('approve');
    runners[0].review = page(2);
    svc.approve(runId, svc.detail(runId).review?.key);
    expect(runners[0].calls.filter((c) => c === 'approve')).toHaveLength(1);
  });

  it('a run that is not the current one is 409 for every run action', async () => {
    const { queued } = svc.enqueue([job(), job()]);
    await flush();
    const other = queued[1].runId;
    conflict(() => svc.answer(other, { fieldId: 'f1', value: 'x' }));
    conflict(() => svc.approve(other));
    conflict(() => svc.keepOpen(other));
    await expect(svc.input(other, { type: 'text', text: 'x' })).rejects.toThrow(ConflictException);
    await expect(svc.control(other, true)).rejects.toThrow(ConflictException);
    await expect(svc.draftAgain(other, 'f1')).rejects.toThrow(ConflictException);
    await expect(svc.close(queued[0].runId)).rejects.toThrow(ConflictException); // running: Close is for a stopped page
    conflict(() => svc.keepOpen(queued[0].runId));
    await expect(svc.control(queued[0].runId, false)).rejects.toThrow(ConflictException); // agent has control: nothing to hand back
    svc.approve(queued[0].runId);
    expect(runners[0].calls).toContain('approve');
  });
});

describe('keep-open (I7)', () => {
  it('the summary says the close timer is pending only while it is armed: set at stop, kept by Keep it open, off while a hand-back decides', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    expect(svc.summary().closing).toBeUndefined();
    await svc.stop(runId);
    expect(svc.summary().closing).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    svc.keepOpen(runId);
    expect(svc.summary().closing).toBe(true);
    await svc.control(runId, true);
    await svc.control(runId, false); // a hand-back deciding: no timer
    expect(svc.summary().closing).toBeUndefined();
  });

  it('the pending flag clears when the timed-out close settles, even if it fails and leaves the run in the slot', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    runners[0].close = async (r) => {
      runners[0].calls.push(`close ${r}`);
      throw new Error('no page');
    };
    await svc.stop(runId);
    expect(svc.summary().closing).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(runners[0].calls).toContain('close timed-out');
    expect(svc.summary().closing).toBeUndefined();
  });

  it('the pending flag stays while the timed-out close is still in flight, and clears when it settles', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    let settle!: () => void;
    runners[0].close = (r) => {
      runners[0].calls.push(`close ${r}`);
      return new Promise<void>((resolve) => (settle = resolve));
    };
    await svc.stop(runId);
    await vi.advanceTimersByTimeAsync(400);
    expect(runners[0].calls).toContain('close timed-out');
    expect(svc.summary().closing).toBe(true);
    settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.summary().closing).toBeUndefined();
  });

  it('a late settle of the timed-out close does not clear the flag a Keep it open re-armed', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    let settle!: () => void;
    runners[0].close = (r) => {
      runners[0].calls.push(`close ${r}`);
      return new Promise<void>((resolve) => (settle = resolve));
    };
    await svc.stop(runId);
    await vi.advanceTimersByTimeAsync(400);
    svc.keepOpen(runId); // re-arms a new timer while the first close is in flight
    settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.summary().closing).toBe(true);
  });

  it('a timed-out close that never settles keeps the flag until the cap, then clears it', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    runners[0].close = (r) => {
      runners[0].calls.push(`close ${r}`);
      return new Promise<void>(() => undefined);
    };
    await svc.stop(runId);
    await vi.advanceTimersByTimeAsync(400);
    expect(runners[0].calls).toContain('close timed-out');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(svc.summary().closing).toBe(true);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(svc.summary().closing).toBeUndefined();
  });

  it('a close that settles in time clears the cap timer: it cannot clear a Keep it open re-arm past the cap', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300_000 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    let settle!: () => void;
    runners[0].close = (r) => {
      runners[0].calls.push(`close ${r}`);
      return new Promise<void>((resolve) => (settle = resolve));
    };
    await svc.stop(runId);
    await vi.advanceTimersByTimeAsync(300_100);
    expect(runners[0].calls).toContain('close timed-out');
    settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.summary().closing).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0); // the cap timer went with the settle
  });

  it('the cap of a still-hung close does not clear a Keep it open re-arm', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300_000 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    runners[0].close = (r) => {
      runners[0].calls.push(`close ${r}`);
      return new Promise<void>(() => undefined);
    };
    await svc.stop(runId);
    await vi.advanceTimersByTimeAsync(300_100);
    expect(runners[0].calls).toContain('close timed-out');
    svc.keepOpen(runId);
    await vi.advanceTimersByTimeAsync(61_000); // the first close's cap fires; the re-arm has ~240 s left
    expect(svc.summary().closing).toBe(true);
  });

  it('a user close clears the pending flag', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.stop(runId);
    expect(svc.summary().closing).toBe(true);
    await svc.close(runId);
    expect(svc.summary().closing).toBeUndefined();
  });

  it('a stopped page closes at max(stop, last input) + keep-open; inputs push it out', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    const t0 = Date.now();
    await svc.stop(runId);
    expect(svc.detail(runId).closeAt).toBe(new Date(t0 + 300).toISOString());
    await vi.advanceTimersByTimeAsync(250);
    await svc.input(runId, { type: 'text', text: 'a' });
    await vi.advanceTimersByTimeAsync(270);
    await svc.input(runId, { type: 'text', text: 'b' });
    expect(svc.detail(runId).closeAt).toBe(new Date(t0 + 820).toISOString());
    await vi.advanceTimersByTimeAsync(80); // 600: past stop + 300 and the first input + 300
    expect(run(runId).state).toBe('stopped');
    await vi.advanceTimersByTimeAsync(218); // 818
    expect(run(runId).state).toBe('stopped');
    await vi.advanceTimersByTimeAsync(4); // 822
    expect(run(runId)).toMatchObject({ state: 'closed', reason: 'timed-out' });
  });

  it('Keep it open pushes it; Try again (hand back) cancels it', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.stop(runId);
    await vi.advanceTimersByTimeAsync(200);
    svc.keepOpen(runId);
    await vi.advanceTimersByTimeAsync(200); // 400: past the first close at 300
    expect(run(runId).state).toBe('stopped');
    await svc.control(runId, true);
    await svc.control(runId, false);
    host(1).setState('running');
    expect(svc.detail(runId).closeAt).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(run(runId).state).toBe('running');
  });

  it('a hand-back from a stopped run cancels the keep-open timer (fix round 1, item 4)', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.stop(runId);
    await svc.control(runId, true);
    await vi.advanceTimersByTimeAsync(290);
    await svc.control(runId, false); // the hand-back is still deciding: the run stays stopped meanwhile
    await vi.advanceTimersByTimeAsync(2000);
    expect(run(runId).state).toBe('stopped');
    expect(runners[0].calls).not.toContain('close timed-out');
    host(1).setState('stopped', { reason: 'unreachable' }); // stopped again by the hand-back's own step
    runners[0].finish(); // the hand-back ends: the timer re-arms
    await vi.advanceTimersByTimeAsync(301);
    expect(run(runId)).toMatchObject({ state: 'closed', reason: 'unreachable' }); // C3: the stopped reason stays
  });

  it('Take control while a stopped run\'s hand-back decides: the hand-back returns, the timer is armed again', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.stop(runId);
    (runners[0] as unknown as { page: unknown }).page = {}; // Try again needs a page
    await svc.control(runId, false); // Try again on the stopped page
    await svc.control(runId, true); // taken back while the hand-back decides
    expect(svc.detail(runId).closeAt).not.toBeNull();
    runners[0].finish(); // the runner's hand-back returns (taken back), the run still stopped
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.detail(runId).closeAt).not.toBeNull();
    await vi.advanceTimersByTimeAsync(301);
    expect(run(runId)).toMatchObject({ state: 'closed', reason: 'timed-out' });
  });

  it('a hand-back taken back ends after a second one began: the second still holds the timer off', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.stop(runId);
    (runners[0] as unknown as { page: unknown }).page = {};
    await svc.control(runId, false);
    const first = runners[0].finish;
    await svc.control(runId, true);
    await svc.control(runId, false); // a second Try again, still deciding
    first(); // the first hand-back returns late
    await vi.advanceTimersByTimeAsync(1000);
    expect(run(runId).state).toBe('stopped');
    expect(svc.detail(runId).closeAt).toBeNull();
  });

  it('Take control counts as use; a refused hand-back re-arms the timer', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.stop(runId);
    await vi.advanceTimersByTimeAsync(200);
    await svc.control(runId, true); // closes at 500 now, not 300
    await vi.advanceTimersByTimeAsync(200);
    expect(run(runId).state).toBe('stopped');
    await svc.control(runId, false);
    runners[0].fail(new ConflictException('Nothing to hand back.'));
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.detail(runId).closeAt).not.toBeNull();
    await vi.advanceTimersByTimeAsync(301);
    expect(run(runId)).toMatchObject({ state: 'closed', reason: 'timed-out' });
  });
});

describe('reload (design A7)', () => {
  it('the input route sends reload to runner.reload, every other input to runner.input', async () => {
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.input(runId, { type: 'reload' });
    await svc.input(runId, { type: 'back' });
    expect(runners[0].calls.filter((c) => c === 'reload' || c === 'input')).toEqual(['reload', 'input']);
  });

  it('Take control and Hand back are refused while a reload is in flight', async () => {
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.stop(runId);
    runners[0].reloading = true;
    await expect(svc.control(runId, true)).rejects.toThrow('Reloading…');
    runners[0].control = 'user';
    await expect(svc.control(runId, false)).rejects.toThrow('Reloading…');
    expect(runners[0].calls).not.toContain('take');
    expect(runners[0].calls).not.toContain('handBack');
    runners[0].reloading = false;
    await svc.control(runId, false);
    expect(runners[0].calls).toContain('handBack');
  });
});

describe('keep-open: a run closed while its hand-back decides', () => {
  const setup = async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.stop(runId);
    (runners[0] as unknown as { page: unknown }).page = {};
    return runId;
  };
  it('closed while a hand-back decides, then it returns: no timer on the dead run', async () => {
    const runId = await setup();
    await svc.control(runId, false);
    await svc.close(runId);
    await vi.advanceTimersByTimeAsync(0);
    runners[0].finish();
    await vi.advanceTimersByTimeAsync(5000);
    expect(runners[0].calls.filter((c) => c.startsWith('close'))).toEqual(['close closed-by-you']);
  });
});

describe('restart (I8, I16)', () => {
  it('maps each state: submitting and confirm ask, every other slot state closes restart, queued stays', () => {
    svc.onModuleDestroy();
    const states = ['queued', 'starting', 'running', 'waiting', 'review', 'submitting', 'stopped', 'confirm', 'submitted', 'closed'];
    // The slot index allows one slot row at a time: seed it without the index, then boot.
    f.handle.sqlite.exec('DROP INDEX apply_runs_one_slot');
    const ids = states.map((state) => f.handle.db.insert(applyRuns).values({ jobId: job(), state, createdAt: new Date() }).returning({ id: applyRuns.id }).get().id);
    svc.boot();
    expect(ids.map((id) => [run(id).state, run(id).reason])).toEqual([
      ['queued', null], ['closed', 'restart'], ['closed', 'restart'], ['closed', 'restart'], ['closed', 'restart'],
      ['confirm', null], ['closed', 'restart'], ['confirm', null], ['submitted', null], ['closed', null],
    ]);
  });

  it('p16: a run the user may have sent from (maybeSent written by the runner) asks after a crash; one that did not closes restart', async () => {
    const [a, b] = [job(), job()];
    const { runId } = svc.enqueue([a]).queued[0];
    await flush();
    host(1).setState('stopped', { reason: 'by-you' });
    host(1).record({ maybeSent: true }); // the runner's write the moment a carrying user send passed
    svc.onModuleDestroy(); // the API dies; the row stays where it was
    f.handle.sqlite.exec('DROP INDEX apply_runs_one_slot');
    const other = f.handle.db.insert(applyRuns).values({ jobId: b, state: 'running', fieldsJson: JSON.stringify({ filled: true }), createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;
    svc.boot();
    expect([run(runId).state, run(runId).reason]).toEqual(['confirm', null]);
    expect(svc.detail(runId).youSent).toBe(true);
    expect([run(other).state, run(other).reason]).toEqual(['closed', 'restart']);
  });
});

describe('boot sends an assumed-send run to confirm', () => {
  it('a slot row with maybeSent (a send of yours in an assumed period) asks at boot, never an unsent end', () => {
    const id = f.handle.db.insert(applyRuns).values({ jobId: job(), state: 'stopped', fieldsJson: JSON.stringify({ maybeSent: true }), createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;
    svc.boot();
    expect([run(id).state, run(id).reason]).toEqual(['confirm', null]);
  });
});

describe('the job moves (I18)', () => {
  it('Snooze during waiting closes job-moved (a snoozed job left the Inbox)', async () => {
    const a = job();
    const { runId } = svc.enqueue([a]).queued[0];
    await flush();
    host(1).setState('waiting', { turn: 'question' as ApplyTurn });
    f.svc.setStatus(a, 'snoozed', 'user');
    await until(() => run(runId).state === 'closed', 'closed');
    expect(run(runId).reason).toBe('job-moved');
  });

  it('Pass during waiting closes job-moved: the runner closed, nothing more from it', async () => {
    const a = job();
    const { runId } = svc.enqueue([a]).queued[0];
    await flush();
    host(1).setState('waiting', { turn: 'question' as ApplyTurn });
    expect(svc.summary().now).toMatchObject({ id: runId, turn: 'question' });
    expect(host(1).job().ingested).toBe(true);
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned' });
    expect(host(1).job().ingested).toBe(false); // the runner's own re-check before a release (I18)
    await until(() => run(runId).state === 'closed', 'closed');
    expect(run(runId).reason).toBe('job-moved');
    expect(runners[0].calls).toEqual(['run', 'close job-moved']);
    // The runner's late calls (an aborted step) change nothing.
    host(1).setState('running');
    host(1).commitSubmitting();
    expect(run(runId).state).toBe('closed');
  });

  it('Undo of a move into To decide ends the job\'s queued run job-moved (invariant 5)', async () => {
    const [a, b] = [job(), job()];
    const { queued } = svc.enqueue([a, b]); // a holds the slot, b waits in the queue
    await flush();
    f.svc.setStatus(b, 'snoozed', 'user'); // b leaves To decide: its queued run ends
    await until(() => run(queued[1].runId).state === 'closed', 'closed');
    f.svc.setStatus(b, 'ingested', 'user'); // back to To decide ...
    const { queued: again } = svc.enqueue([b]);
    expect(run(again[0].runId).state).toBe('queued');
    f.svc.undoMove(b, f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, b)).orderBy(desc(statusEvents.id)).get()!.id); // ... and Undo puts it back to Snoozed
    await until(() => run(again[0].runId).state === 'closed', 'closed');
    expect(run(again[0].runId).reason).toBe('job-moved');
    expect(run(queued[0].runId).state).not.toBe('closed'); // the other job's run is untouched
  });

  it('queued job archived meanwhile -> closed job-moved (the hook, and the re-check at start)', async () => {
    const [a, b, c] = [job(), job(), job()];
    const { queued } = svc.enqueue([a, b, c]);
    await flush();
    f.svc.patch(b, { archived: true });
    await until(() => run(queued[1].runId).state === 'closed', 'closed');
    expect(run(queued[1].runId).reason).toBe('job-moved');
    // No hook (a write outside JobsService): the start re-checks the job.
    f.handle.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, c)).run();
    await svc.stop(queued[0].runId);
    await svc.close(queued[0].runId);
    await flush();
    expect(run(queued[2].runId)).toMatchObject({ state: 'closed', reason: 'job-moved' });
    expect(runners).toHaveLength(1);
  });

  it('a job moved back before its hook ran keeps its run', async () => {
    const a = job();
    const { runId } = svc.enqueue([a]).queued[0];
    f.svc.patch(a, { archived: true });
    f.svc.patch(a, { archived: false });
    await flush();
    expect(run(runId).state).not.toBe('closed');
  });
});

describe('start over', () => {
  it('closes the old open run and queues the new one first, in one transaction', async () => {
    const [a, b] = [job(), job()];
    const { queued } = svc.enqueue([a, b]);
    await flush();
    await svc.stop(queued[0].runId);
    const id = svc.startOver(queued[0].runId);
    expect(run(queued[0].runId)).toMatchObject({ state: 'closed', reason: 'closed-by-you' });
    await flush();
    expect(runners[0].calls).toContain('close closed-by-you');
    await flush();
    expect(run(id).state).toBe('running'); // first in the queue, before b's run
    expect(run(queued[1].runId).state).toBe('queued');
  });

  it('a failed insert rolls the close back', async () => {
    const a = job();
    const { runId } = svc.enqueue([a]).queued[0];
    await flush();
    await svc.stop(runId);
    await svc.close(runId);
    const again = svc.enqueue([a]).queued[0].runId;
    f.handle.sqlite.exec("CREATE TRIGGER no_queue BEFORE INSERT ON apply_runs WHEN NEW.state = 'queued' BEGIN SELECT RAISE(ABORT, 'refused'); END");
    expect(() => svc.startOver(runId)).toThrow(/refused/);
    expect(run(again).state).not.toBe('closed'); // the job's open run is still open
  });

  it('refused for a submitted run, a run at confirm and a job out of the Inbox', async () => {
    const [a, b] = [job(), job()];
    const { queued } = svc.enqueue([a, b]);
    await flush();
    host(1).setState('confirm');
    conflict(() => svc.startOver(queued[0].runId));
    svc.confirm(queued[0].runId, true);
    conflict(() => svc.startOver(queued[0].runId));
    f.svc.setStatus(a, 'ingested', 'user'); // I applied's Undo: back in the Inbox, the run still submitted
    conflict(() => svc.startOver(queued[0].runId));
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned' });
    conflict(() => svc.startOver(queued[1].runId));
  });
});

describe('job URLs', () => {
  const real = { port: 3430, fakeReader: false };
  const fake = { port: 3430, fakeReader: true };

  it('loopback job URL refused unless offline; the API itself always', () => {
    for (const u of ['http://127.0.0.1:5000/a', 'http://localhost/x', 'http://localhost./x', 'http://app.localhost/x', 'http://[::1]:8080/', 'http://10.1.2.3/', 'http://192.168.0.5/', 'http://0x7f000001/', 'http://169.254.169.254/'])
      expect([u, urlRefused(u, real), urlRefused(u, fake)]).toEqual([u, true, false]);
    for (const u of ['http://127.0.0.1:3430/api', 'http://localhost:3430/', 'http://[::ffff:127.0.0.1]:3430/', 'http://0.0.0.0:3430/'])
      expect([u, urlRefused(u, real), urlRefused(u, fake)]).toEqual([u, true, true]);
    for (const u of ['https://boards.example.com/j/1', 'http://jobs.acme.io:3430/x'])
      expect([u, urlRefused(u, real), urlRefused(u, fake)]).toEqual([u, false, false]);
    for (const u of ['ftp://acme.example/', 'javascript:alert(1)', 'file:///etc/passwd', 'not a url'])
      expect([u, urlRefused(u, fake)]).toEqual([u, true]);
  });

  it('enqueue skips a refused URL', () => {
    const a = job('http://127.0.0.1:5000/post');
    expect(svc.enqueue([a]).skipped).toEqual([{ id: a, why: 'url-refused' }]);
    svc.onModuleDestroy();
    svc = build({ cfg: { home: f.home, port: 3430, fakeReader: true } });
    expect(svc.enqueue([a]).queued).toHaveLength(1);
  });
});

describe('basics', () => {
  it('reads the first line, email and phone from the resume text; city from the profile', () => {
    f.handle.db.update(profile).set({ resumeText: '\n  -Ada $Love|lace [*]  \nada.l@x.io · (555) 010-0199\n2026', homeCity: 'Chicago, IL' }).where(eq(profile.id, 1)).run();
    expect(svc.basics()).toEqual({ fullName: '-Ada $Love|lace [*]', email: 'ada.l@x.io', phone: '(555) 010-0199', city: 'Chicago, IL' });
    expect(basicsOf('Ada\nBorn 2026 12\nphone +1 555 0100 77')).toMatchObject({ phone: '+1 555 0100 77' });
    expect(basicsOf(null)).toEqual({ fullName: null, email: null, phone: null });
  });
});

describe('round B: C2 an Undo does not queue a second application', () => {
  it('a job with a submitted run is skipped already-submitted after the move to Applied is undone; no new run, the summary says so', async () => {
    const a = job();
    const { runId } = svc.enqueue([a]).queued[0];
    await flush();
    host(1).record({ host: 'acme.example' });
    host(1).submitted(Buffer.from('jpeg'), 'Thank you');
    f.svc.setStatus(a, 'ingested', 'user'); // Undo of the move to Applied
    expect(f.svc.list().jobs.find((j) => j.id === a)).toMatchObject({ status: 'ingested', agentApplied: true });
    expect(svc.enqueue([a])).toEqual({ queued: [], skipped: [{ id: a, why: 'already-submitted' }] });
    expect(runsOf(a).map((r) => [r.id, r.state])).toEqual([[runId, 'submitted']]);
  });

  describe('undoable: the send\'s move is still the job\'s newest, on a job not archived', () => {
    const sent = async () => {
      const a = job();
      const { runId } = svc.enqueue([a]).queued[0];
      await flush();
      host(1).record({ host: 'acme.example' });
      host(1).submitted(Buffer.from('jpeg'), 'Thank you');
      return { a, runId, undoable: () => svc.detail(runId).undoableForMs! > 0 };
    };
    it('true right after the send; false once the job moved on (Interviewing and back, an archive)', async () => {
      const { a, undoable } = await sent();
      expect(undoable()).toBe(true);
      f.clock.t += 1000; f.svc.setStatus(a, 'interviewing', 'user');
      expect(undoable()).toBe(false);
      f.clock.t += 1000; f.svc.setStatus(a, 'applied', 'user');
      expect([f.svc.list().jobs.find((j) => j.id === a)!.status, undoable()]).toEqual(['applied', false]);
    });
    it('counts down the window: 59_999 ms after the send leaves 1, at 60_000 it is 0, and the server refuses past it', async () => {
      const { a, runId } = await sent();
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }); // this spec's clock is the real one: freeze it, then place it from the send's own time
      try {
        const sentAt = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, a)).orderBy(desc(statusEvents.id)).get()!.at.getTime(); // the send's own time from its status event, never derived from undoableForMs
        vi.setSystemTime(sentAt + 59_999);
        expect(svc.detail(runId).undoableForMs).toBe(1);
        vi.setSystemTime(sentAt + 60_000);
        expect(svc.detail(runId).undoableForMs).toBe(0);
        vi.setSystemTime(sentAt + 60_001); // the server refuses
        expect(svc.detail(runId).undoableForMs).toBe(0);
        expect(() => f.svc.setStatus(a, 'ingested', 'user')).toThrow('Too late to undo that move');
      } finally { vi.useRealTimers(); }
    });
    it('false on an archived job', async () => {
      const { a, undoable } = await sent();
      f.svc.patch(a, { archived: true });
      expect(undoable()).toBe(false);
    });
    it('false after a snooze from Applied and an automatic wake', async () => {
      const { a, undoable } = await sent();
      f.clock.t += 1000; f.svc.setStatus(a, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + 3_600_000).toISOString() });
      f.handle.db.update(jobs).set({ snoozeUntil: new Date(0) }).where(eq(jobs.id, a)).run(); // the wake time has come (the clock here is real)
      expect(f.svc.wake(a)).toBe(true);
      expect([f.svc.list().jobs.find((j) => j.id === a)!.status, undoable()]).toEqual(['applied', false]);
    });
    it('false after a snooze from Applied and Wake now by hand', async () => {
      const { a, undoable } = await sent();
      f.clock.t += 1000; f.svc.setStatus(a, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + 3_600_000).toISOString() });
      f.clock.t += 1000; f.svc.setStatus(a, 'applied', 'user');
      expect(undoable()).toBe(false);
    });
    it('the summary list does not work it out (only the run shown does)', async () => {
      const { runId } = await sent();
      const spy = vi.spyOn(f.svc, 'sendUndoMs');
      const row = svc.summary().finished.find((v) => v.id === runId);
      expect(row).toBeDefined();
      expect(row).not.toHaveProperty('undoableForMs');
      expect(spy).not.toHaveBeenCalled();
      expect(svc.detail(runId).undoableForMs).toBeGreaterThan(0);
      expect(spy).toHaveBeenCalledTimes(1);
    });
    it('true for a send confirmed while snoozed from To decide (the job is in Applied)', async () => {
      const a = job();
      const { runId } = svc.enqueue([a]).queued[0];
      await flush();
      f.svc.setStatus(a, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + 3_600_000).toISOString() });
      host(1).record({ host: 'acme.example' });
      host(1).submitted(Buffer.from('jpeg'), 'Thank you');
      expect(svc.detail(runId).undoableForMs).toBeGreaterThan(0);
    });
  });

  it('a job the agent never sent has no agentApplied', () => {
    const a = job();
    expect(f.svc.list().jobs.find((j) => j.id === a)?.agentApplied).toBeUndefined();
  });
});

describe('round B: C3 a stopped run that could not apply keeps its reason when it closes', () => {
  for (const [stopped, close] of [['no-apply', 'timed-out'], ['no-apply', 'closed-by-you'], ['unreachable', 'timed-out'], ['no-apply', 'job-moved'], ['needs-file', 'timed-out'], ['needs-file', 'closed-by-you']] as const)
    it(`${stopped} then closed ${close} -> closed ${stopped}`, async () => {
      const a = job();
      const { runId } = svc.enqueue([a]).queued[0];
      await flush();
      host(1).setState('stopped', { reason: stopped });
      host(1).closed(close);
      expect(run(runId)).toMatchObject({ state: 'closed', reason: stopped });
      expect(svc.summary().finished[0]).toMatchObject({ id: runId, reason: stopped });
    });

  it('control: a stopped by-you run closes with the closing reason', async () => {
    const a = job();
    const { runId } = svc.enqueue([a]).queued[0];
    await flush();
    host(1).setState('stopped', { reason: 'by-you' });
    host(1).closed('timed-out');
    expect(run(runId)).toMatchObject({ state: 'closed', reason: 'timed-out' });
  });

  it('start over on a no-apply run keeps its reason too', async () => {
    const a = job();
    const { runId } = svc.enqueue([a]).queued[0];
    await flush();
    host(1).setState('stopped', { reason: 'no-apply' });
    svc.startOver(runId);
    expect(run(runId)).toMatchObject({ state: 'closed', reason: 'no-apply' });
  });
});

describe('round B: S5 pending cleanups survive a restart', () => {
  const closedRow = (jobId: number, reason: string, cleanup: string[]) =>
    f.handle.db.insert(applyRuns).values({ jobId, state: 'closed', reason, endedAt: new Date(), fieldsJson: JSON.stringify({ filled: true, cleanup }), createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;
  const restart = () => {
    svc.onModuleDestroy();
    svc = build();
  };

  it('a step puts the origins loaded so far on the run row; a send drops them', async () => {
    const [a, b] = [job(), job()];
    const { queued } = svc.enqueue([a, b]);
    await flush();
    origins = ['https://acme.example', 'https://cdn.example'];
    host(1).step({ kind: 'ok', text: 'Opened' });
    expect(JSON.parse(run(queued[0].runId).fieldsJson!).cleanup).toEqual(origins);
    host(1).submitted(Buffer.from('jpeg'), 'ok');
    expect(JSON.parse(run(queued[0].runId).fieldsJson!)).not.toHaveProperty('cleanup');
  });

  it('a run cut short by a restart: its origins are cleared on boot, before the next run starts', async () => {
    const [a, b] = [job(), job()];
    const { runId } = svc.enqueue([a]).queued[0];
    await flush();
    origins = ['https://acme.example'];
    host(1).step({ kind: 'ok', text: 'Opened' });
    svc.onModuleDestroy(); // the API dies mid-run
    expect(cleared).toEqual([]);
    f.handle.db.insert(applyRuns).values({ jobId: b, state: 'queued', pos: 1, createdAt: new Date() }).run();
    svc = build();
    await until(() => runners.length === 2, 'the next run');
    expect(run(runId)).toMatchObject({ state: 'closed', reason: 'restart' });
    expect(cleared).toEqual(['https://acme.example']);
    expect(log.indexOf('clear https://acme.example')).toBeLessThan(log.indexOf('2 run'));
    expect(JSON.parse(run(runId).fieldsJson!).cleanup).toEqual([]); // each run once
  });

  it('No at confirm, then a restart before the slot frees: cleared on boot, before the next run', async () => {
    const [a, b] = [job(), job()];
    f.handle.db.insert(applyRuns).values({ jobId: b, state: 'queued', pos: 1, createdAt: new Date() }).run();
    closedRow(a, 'not-sent', ['https://acme.example', 'https://ats.example']);
    restart();
    await until(() => runners.length === 1, 'the next run');
    expect(cleared).toEqual(['https://acme.example', 'https://ats.example']);
    expect(log.indexOf('clear https://ats.example')).toBeLessThan(log.indexOf('1 run'));
  });

  it('a No on a confirm row after a restart (no runner left) clears its origins once the slot is free', async () => {
    const a = job();
    const id = f.handle.db.insert(applyRuns).values({ jobId: a, state: 'confirm', fieldsJson: JSON.stringify({ filled: true, cleanup: ['https://acme.example'] }), createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;
    restart();
    expect(run(id).state).toBe('confirm'); // boot leaves a confirm row for the user
    await flush();
    expect(cleared).toEqual([]);
    svc.confirm(id, false);
    await until(() => cleared.length === 1, 'the clear');
    expect(cleared).toEqual(['https://acme.example']);
  });

  it('a submitted run\'s origins and a run with nothing pending are not cleared', async () => {
    const [a, b] = [job(), job()];
    f.handle.db.insert(applyRuns).values({ jobId: a, state: 'submitted', fieldsJson: JSON.stringify({ filled: true, cleanup: ['https://acme.example'] }), createdAt: new Date() }).run();
    closedRow(b, 'timed-out', []);
    restart();
    await flush();
    expect(cleared).toEqual([]);
  });
});

describe('final review R2: browser chores run one at a time and the queue always moves on', () => {
  const confirmRow = (jobId: number, origin: string) =>
    f.handle.db.insert(applyRuns).values({ jobId, state: 'confirm', fieldsJson: JSON.stringify({ filled: true, cleanup: [origin] }), createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;

  it('p10b: No on x while y is live, then Yes on y: z starts and no two chores overlap', async () => {
    slow = true;
    const { queued } = svc.enqueue([job(), job(), job()]);
    await flush();
    origins = ['https://x.example'];
    host(1).step({ kind: 'ok', text: 'Opened' });
    host(1).setState('confirm'); // x at confirm; y starts
    await until(() => runners.length === 2, 'y');
    svc.confirm(queued[0].runId, false); // x's cleanup waits for the slot
    host(2).setState('confirm'); // y at confirm: the slot frees, x's cleanup and y's reset are due together
    svc.confirm(queued[1].runId, true);
    await until(() => runners.length === 3, 'z started');
    expect(runners[0].calls).toContain('close not-sent');
    expect(most).toBe(1);
  });

  it('two No at once after a restart: both clear, one at a time, and the next run starts after them', async () => {
    const [a, b] = [job(), job()];
    const [x, y] = [confirmRow(a, 'https://x.example'), confirmRow(b, 'https://y.example')];
    svc.onModuleDestroy();
    slow = true;
    svc = build();
    await flush();
    svc.confirm(x, false);
    svc.confirm(y, false);
    svc.enqueue([job()]); // the slot is free: it starts once both clears have ended
    await until(() => runners.length === 1, 'the queued run');
    expect(cleared).toHaveLength(2);
    expect([...cleared].sort()).toEqual(['https://x.example', 'https://y.example']);
    expect(most).toBe(1);
  });

  it('a cleanup that throws is logged; the next cleanup still runs and the queue of 3 starts', async () => {
    const { queued } = svc.enqueue([job(), job(), job()]);
    await flush();
    host(1).setState('confirm');
    await until(() => runners.length === 2, 'y');
    host(2).setState('confirm');
    await until(() => runners.length === 3, 'z');
    origins = ['https://z.example'];
    host(3).step({ kind: 'ok', text: 'Opened' });
    runners[0].close = async () => {
      throw new Error('chrome gone');
    };
    svc.confirm(queued[0].runId, false); // throws in its cleanup
    svc.confirm(queued[1].runId, false); // a second cleanup after the failing one
    const more = svc.enqueue([job()]).queued[0].runId;
    await host(3).setState('stopped', { reason: 'by-you' });
    await svc.close(queued[2].runId);
    await until(() => runners.length === 4 && ['running', 'review', 'queued'].includes(run(more).state) && run(more).state !== 'queued', 'the next run');
    expect(runners[1].calls).toContain('close not-sent');
  });
});

describe('round C2: a chore that never settles is abandoned at 60 s', () => {
  const FAKE = { toFake: ['setTimeout', 'clearTimeout'] as ('setTimeout' | 'clearTimeout')[] };
  /** a ends at confirm (its reset chore calls the browser close, `closeHook`), then b is queued behind the chore. */
  const stuckReset = async (hook: () => Promise<void>) => {
    vi.useFakeTimers(FAKE);
    closeHook = () => (closes++, hook());
    const a = svc.enqueue([job()]).queued[0].runId;
    await flush();
    host(1).setState('confirm');
    await flush();
    const b = svc.enqueue([job()]).queued[0].runId;
    await flush();
    expect(run(b).state).toBe('queued'); // the chore holds the queue
    return { a, b };
  };

  it('a never-settling chore: the next queued run starts after 60 s, and the browser is force-closed', async () => {
    const { b } = await stuckReset(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(run(b).state).toBe('queued');
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(run(b).state).toBe('running');
    expect(closes).toBe(2); // the stuck close, then the forced one
  });

  it('a chore that settles late does not touch the new run\'s browser', async () => {
    let release: () => void = () => undefined;
    const { b } = await stuckReset(() => (closes === 1 ? new Promise<void>((r) => (release = r)) : Promise.resolve()));
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(run(b).state).toBe('running');
    const sessions = join(f.home, 'apply-profile', 'Default', 'Sessions');
    mkdirSync(sessions, { recursive: true }); // the new run's own session files
    release();
    await flush();
    expect(existsSync(sessions)).toBe(true); // the late reset skipped its dropSessions
    expect(closes).toBe(2);
  });

  it('a chore that settles in time is unaffected: no forced close', async () => {
    vi.useFakeTimers(FAKE);
    closeHook = () => (closes++, Promise.resolve());
    svc.enqueue([job()]);
    await flush();
    host(1).setState('confirm');
    await flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(closes).toBe(1);
  });

  it('C3: a late close of the timed-out chore\'s run does not reset the new run\'s browser', async () => {
    let release: () => void = () => undefined;
    vi.useFakeTimers(FAKE);
    closeHook = () => (closes++, Promise.resolve());
    const a = svc.enqueue([job()]).queued[0].runId;
    await flush();
    host(1).setState('confirm');
    await flush();
    runners[0].close = () => new Promise<void>((r) => (release = () => (host(1).closed('not-sent'), r())));
    svc.confirm(a, false); // its cleanup never settles
    const b = svc.enqueue([job()]).queued[0].runId;
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(run(b).state).toBe('running');
    const before = closes;
    release(); // the old run's close finally ends in host.closed
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(closes).toBe(before); // no reset queued: the new run's Chrome is untouched
    expect(run(b).state).toBe('running');
  });
});

describe('sanitize round 1, batch B', () => {
  const FAKE = { toFake: ['setTimeout', 'clearTimeout', 'Date'] as ('setTimeout' | 'clearTimeout' | 'Date')[] };
  const keepOpen1 = () => f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();

  it('B1: Start over on a stopped run the user may have sent from is refused and the run asks Did it go through?', async () => {
    const a = job();
    const { runId } = svc.enqueue([a]).queued[0];
    await flush();
    host(1).setState('stopped', { reason: 'by-you' });
    host(1).record({ maybeSent: true });
    runners[0].maybeSent = true;
    expect(() => svc.startOver(runId)).toThrow(new ConflictException('This one may have been sent. Answer Did it go through? first.'));
    await flush();
    expect(run(runId)).toMatchObject({ state: 'confirm', reason: null });
    expect(runsOf(a)).toHaveLength(1); // no new queued run
  });

  it('A2 (service): a hand-back on a busy page, then Stop: the hand-back settles and keep-open arms', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers(FAKE);
    keepOpen1();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    runners[0].settleOnStop = true;
    await svc.control(runId, true);
    await svc.control(runId, false); // the page is busy: the hand-back would never settle by itself
    await svc.stop(runId);
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.detail(runId).closeAt).not.toBeNull();
    await vi.advanceTimersByTimeAsync(301);
    expect(run(runId)).toMatchObject({ state: 'closed', reason: 'timed-out' });
  });

  describe('B2: the run rows read their jobs only', () => {
    it('summary() and detail() ask for the run jobs\' summaries, never the whole list', async () => {
      const [a, b, c] = [job(), job(), job()];
      svc.enqueue([a, b]);
      await flush();
      const list = vi.spyOn(f.svc, 'list');
      const only = vi.spyOn(f.svc, 'summariesOf');
      const s = svc.summary();
      svc.detail(s.now!.id);
      expect(list).not.toHaveBeenCalled();
      expect(only.mock.calls.map(([ids]) => [...ids].sort())).toEqual([[a, b], [s.now!.jobId]]);
      const all = f.svc.list().jobs;
      for (const v of [s.now!, ...s.queue]) {
        const j = all.find((x) => x.id === v.jobId)!;
        expect([v.company, v.title, v.score, v.jobBack, v.jobStatus]).toEqual([j.company, j.title, j.score, j.status === 'ingested' && !j.archived, j.status]);
      }
      expect(f.svc.summariesOf([a, c])).toEqual(all.filter((x) => [a, c].includes(x.id)).sort((x, y) => x.id - y.id));
      expect(f.svc.summariesOf([])).toEqual([]);
    });
  });

  it('a submitted run\'s row carries its job\'s current status', () => {
    const a = job();
    f.handle.db.insert(applyRuns).values({ jobId: a, state: 'submitted', endedAt: new Date(), createdAt: new Date() }).run();
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned' });
    expect(svc.summary().finished.find((v) => v.jobId === a)?.jobStatus).toBe('done');
  });

  it('a submitted run\'s row says its job is archived, by the service\'s own archive', () => {
    const [a, b] = [job(), job()];
    for (const jobId of [a, b]) f.handle.db.insert(applyRuns).values({ jobId, state: 'submitted', endedAt: new Date(), createdAt: new Date() }).run();
    f.svc.patch(a, { archived: true });
    const of = (id: number) => svc.summary().finished.find((v) => v.jobId === id);
    expect(of(a)?.jobArchived).toBe(true);
    expect(of(b)?.jobArchived).toBe(false);
  });

  describe('B3: the screencast follows the viewer', () => {
    /** A page whose CDP sessions are recorded; `frame(n, data)` is Chrome sending one. `url` is the address the page reports. */
    const castPage = (url = 'https://acme.example/apply') => {
      const sessions: { handlers: Record<string, (f: unknown) => void>; detached: boolean; sent: string[] }[] = [];
      const page = {
        url: () => url,
        context: () => ({
          newCDPSession: async () => {
            const sess = { handlers: {} as Record<string, (f: unknown) => void>, detached: false, sent: [] as string[] };
            sessions.push(sess);
            return { on: (ev: string, h: (x: unknown) => void) => void (sess.handlers[ev] = h), send: async (m: string) => void sess.sent.push(m), detach: async () => void (sess.detached = true) };
          },
        }),
      };
      return { sessions, page, frame: (n: number, data: string) => sessions[n].handlers['Page.screencastFrame']({ sessionId: 1, data }) };
    };
    const start = async (url?: string) => {
      svc.onModuleDestroy();
      vi.useFakeTimers({ toFake: ['Date'] });
      svc = build();
      svc.enqueue([job()]);
      await flush();
      const cast = castPage(url);
      (runners[0] as unknown as { page: unknown }).page = cast.page;
      host(1).changed();
      await flush();
      return cast;
    };
    const live = () => (svc as unknown as { live: { frame?: { jpeg: string; host?: string; path?: string }; cast?: unknown } }).live!;

    it('a viewer that polled within 20 s keeps the cast going', async () => {
      const c = await start();
      expect(c.sessions).toHaveLength(1);
      expect(c.sessions[0].sent).toContain('Page.startScreencast');
      vi.setSystemTime(Date.now() + 10_000);
      await svc.frame(0); // a poll
      vi.setSystemTime(Date.now() + 15_000); // 25 s since the run started, 15 s since the poll
      c.frame(0, 'A');
      expect(live().frame).toMatchObject({ jpeg: 'A', host: 'acme.example', path: '/apply' });
      expect(c.sessions[0].detached).toBe(false);
    });

    it('a page that did not load carries no address: the pill is empty, not the browser\'s error page', async () => {
      const c = await start('chrome-error://chromewebdata/');
      c.frame(0, 'A');
      expect(live().frame).toMatchObject({ jpeg: 'A', host: '', path: '' });
    });

    it('no poll for 20 s: the cast stops at the next frame; the next poll restarts it and gets a frame', async () => {
      const c = await start();
      vi.setSystemTime(Date.now() + 21_000);
      c.frame(0, 'B');
      await flush();
      expect(c.sessions[0].detached).toBe(true);
      expect(live().cast).toBeUndefined();
      expect(live().frame).toBeUndefined(); // nobody is looking: the frame was not kept
      host(1).changed(); // a runner change does not bring it back
      await flush();
      expect(c.sessions).toHaveLength(1);
      const { seq } = (await svc.frame(0))!; // a poll
      await flush();
      expect(c.sessions).toHaveLength(2);
      const next = svc.frame(seq);
      c.frame(1, 'C');
      expect((await next)?.jpeg).toBe('C');
    });
  });

  it('B4/A6: Q-C answers from the host and company key in the run rows: no job read, no run parsed', async () => {
    const mine = job();
    const { runId } = svc.enqueue([mine]).queued[0];
    await flush();
    const submitted = (host: string, o: object = {}, jobId = job()) => f.handle.db.insert(applyRuns).values({ jobId, state: 'submitted', fieldsJson: JSON.stringify({ host, ...o }), createdAt: new Date() }).run();
    for (let i = 0; i < 5; i++) submitted('boards.other.example');
    submitted('jobs.acme.example', {}, mine); // this job, sent there already
    const detail = vi.spyOn((svc as unknown as { jobs: { detail: () => unknown } }).jobs, 'detail');
    const read = vi.spyOn(svc as unknown as { json: (r: unknown) => unknown }, 'json');
    expect(host(1).firstForEmployer('jobs.acme.example')).toBe(false);
    expect(host(1).firstForEmployer('careers.new.example')).toBe(true);
    expect(detail).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(run(runId).state).toBe('running');
  });

  it('A6: the run row keeps its company key from the start; another job of that company on that host is not a first', async () => {
    const parse = (companyName: string, positionTitle = 'Engineer') => ({ companyName, positionTitle, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] });
    const [a, b, c] = [job(), job(), job()];
    seedRun(f, { jobId: a, kind: 'read', state: 'done', output: parse('Acme Corp') });
    seedRun(f, { jobId: b, kind: 'read', state: 'done', output: parse('ACME, Inc.', 'Designer') });
    seedRun(f, { jobId: c, kind: 'read', state: 'done', output: parse('Other Inc') });
    const [ra] = svc.enqueue([a]).queued.map((q) => q.runId);
    await flush();
    host(1).record({ host: 'boards.example' });
    host(1).submitted(Buffer.from('j'), '');
    await flush();
    expect(JSON.parse(run(ra).fieldsJson ?? '{}')).toMatchObject({ companyKey: 'acme', host: 'boards.example' });
    svc.enqueue([b, c]);
    await flush();
    const detail = vi.spyOn((svc as unknown as { jobs: { detail: () => unknown } }).jobs, 'detail');
    expect([host(2).firstForEmployer('boards.example'), host(2).firstForEmployer('other.example')]).toEqual([false, true]);
    expect(detail).not.toHaveBeenCalled();
  });
});

describe('copies of applied jobs', () => {
  const role = (id: number, title = 'Staff Eng') => seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: title, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null } });
  const pair = () => { const [a, b] = [job(), job()]; role(a); role(b); return [a, b]; };

  it('enqueue skips a copy of an applied job with copy-applied, before not-in-inbox, and writes no run; the rest queue', () => {
    const [a, b] = pair();
    const c = job();
    role(c, 'Other');
    f.svc.setStatus(a, 'applied', 'user');
    f.handle.db.update(jobs).set({ status: 'initialized', duplicateOf: a }).where(eq(jobs.id, b)).run(); // a stopped copy: not in the Inbox either
    const r = svc.enqueue([b, c]);
    expect(r.skipped).toEqual([{ id: b, why: 'copy-applied' }]);
    expect(r.queued.map((q) => q.jobId)).toEqual([c]);
    expect(runsOf(b)).toEqual([]);
  });

  it.each([['copy-applied', true], ['not-in-inbox', false]])('I4: enqueue on a copy the AI moved to Done is skipped %s (original applied: %s) and writes no run', (why, applied) => {
    const [a, b] = pair();
    seedRun(f, { jobId: b, kind: 'match', state: 'done', output: { copyOf: a, checked: [a], failed: false, confidence: 99 } });
    const matchId = f.handle.db.select().from(runs).where(eq(runs.jobId, b)).all().find((r) => r.kind === 'match')!.id;
    f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, b)).run();
    if (applied) f.svc.setStatus(a, 'applied', 'user');
    f.svc.setStatus(b, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: matchId });
    const r = svc.enqueue([b]);
    expect(r.skipped).toEqual([{ id: b, why }]);
    expect(r.queued).toEqual([]);
    expect(runsOf(b)).toEqual([]);
  });

  it('a queued run whose job became a copy of an applied job is closed copy-applied and never started', async () => {
    svc.setPaused(true);
    const [a, b] = pair();
    const id = svc.enqueue([b]).queued[0].runId;
    f.svc.setStatus(a, 'applied', 'user');
    svc.setPaused(false);
    await flush();
    expect(run(id)).toMatchObject({ state: 'closed', reason: 'copy-applied' });
    expect(JSON.parse(run(id).fieldsJson!).appliedBefore).toBe(a);
    expect(svc.detail(id).appliedBefore).toMatchObject({ id: a });
    expect(runners).toHaveLength(0);
  });

  it('host.blocked: an applied posting by link blocks; Apply anyway clears it; full adds copyBlock', async () => {
    const a = job('https://acme.example/jobs/9');
    const b = job();
    role(a);
    role(b); // same role: b is a copy of a
    svc.enqueue([b]);
    await flush();
    f.svc.setStatus(a, 'applied', 'user'); // applied after the run started
    (svc as unknown as { generation: number }).generation++; // a stale run: a read is still answered (a guarded call would give undefined)
    expect(host(1).blocked('https://www.acme.example/jobs/9/apply?utm_source=x')?.other ?? null).toBe(a);
    expect(host(1).blocked('https://acme.example/jobs/10')?.other ?? null).toBeNull();
    expect(host(1).blocked('https://acme.example/jobs/10', true)?.other ?? null).toBe(a); // full: the copy block
    f.svc.applyAgain(b, true);
    expect(host(1).blocked('https://acme.example/jobs/9')?.other ?? null).toBeNull();
    expect(host(1).blocked('https://acme.example/jobs/10', true)?.other ?? null).toBeNull();
  });

  it('the snapshot pass starts one run: two startable queued runs leave the second queued', async () => {
    svc.setPaused(true);
    const [b, c] = [job(), job()];
    const [qb, qc] = svc.enqueue([b, c]).queued.map((q) => q.runId);
    svc.setPaused(false);
    await flush();
    expect([run(qb).state, run(qc).state]).toEqual(['running', 'queued']);
    expect(runners).toHaveLength(1);
  });

  it('a pass over several runs held by one pending copy builds the copy index once, not once per row', async () => {
    svc.setPaused(true);
    const a = job();
    role(a);
    const bs = [job(), job(), job(), job()];
    bs.forEach((b) => role(b));
    svc.enqueue(bs); // queued before a's run reaches confirm
    f.handle.db.insert(applyRuns).values({ jobId: a, state: 'confirm', createdAt: new Date() }).run();
    const spy = vi.spyOn(f.handle.sqlite, 'prepare');
    svc.setPaused(false);
    await flush();
    const builds = spy.mock.calls.filter(([q]) => /from "runs"/.test(String(q))).length; // the index reads runs once per build
    spy.mockRestore();
    expect(bs.map((b) => svc.summary().queue.find((q) => q.jobId === b)?.state)).toEqual(['queued', 'queued', 'queued', 'queued']);
    expect(builds).toBeLessThanOrEqual(1);
  });

  it('a queued run held by another job\'s "Did it go through?" says so (heldBy); the run that is free and a later answer leave none', async () => {
    svc.setPaused(true);
    const [a, b] = pair();
    const c = job();
    role(c, 'Other');
    svc.enqueue([b, c]);
    const ac = f.handle.db.insert(applyRuns).values({ jobId: a, state: 'confirm', createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;
    svc.setPaused(false);
    await flush();
    const held = () => svc.summary().queue.map((q) => [q.jobId, q.heldBy]);
    expect(held()).toEqual([[b, { company: 'Acme' }]]); // c started: only b is queued, held by a
    svc.confirm(ac, false);
    await flush();
    expect(svc.summary().queue.every((q) => q.heldBy === undefined)).toBe(true);
  });

  // A live run that lands on a posting whose only applied signal is another job's "Did it go through?" is not stopped as applied
  // before: it closes copy-pending, nothing filled, and goes back to the queue held until that answer.
  describe('a landed page whose posting waits on "Did it go through?"', () => {
    /** X's run sits at confirm, having landed on L; Y (another role, so no copy block) runs and lands on L; C queues behind Y. */
    const landedOnPending = async () => {
      svc.setPaused(true);
      const L = 'https://emp.example/jobs/77';
      const [x, y, c] = [job(), job(), job()];
      role(x, 'Platform Eng');
      role(y, 'Data Eng');
      role(c, 'Other');
      const xr = f.handle.db.insert(applyRuns).values({ jobId: x, state: 'confirm', createdAt: new Date(), fieldsJson: JSON.stringify({ landedUrl: L }) }).returning({ id: applyRuns.id }).get().id;
      const [qy, qc] = svc.enqueue([y, c]).queued.map((q) => q.runId);
      svc.setPaused(false);
      await flush();
      expect([run(qy).state, run(qc).state]).toEqual(['running', 'queued']);
      return { L, x, y, c, xr, qy, qc };
    };
    const open = (jobId: number) => f.handle.db.select().from(applyRuns).where(eq(applyRuns.jobId, jobId)).all().filter((r) => r.state !== 'closed');

    it('host.blocked names the pending job as pending, and a definite job at the same posting first', async () => {
      const t = await landedOnPending();
      expect(host(1).blocked(t.L)).toEqual({ other: t.x, pending: true });
      const z = job();
      f.handle.db.insert(applyRuns).values({ jobId: z, state: 'submitted', createdAt: new Date(), fieldsJson: JSON.stringify({ landedUrl: t.L }) }).run();
      expect(host(1).blocked(t.L)).toEqual({ other: z, pending: false });
    });

    it.each([false, true])('closed copy-pending: held in the queue while X waits (the next run starts), then Yes=%s', async (sent) => {
      const t = await landedOnPending();
      host(1).record({ appliedBefore: t.x });
      await runners[0].close('copy-pending');
      await flush();
      expect(run(t.qy)).toMatchObject({ state: 'closed', reason: 'copy-pending' });
      const [held] = open(t.y);
      expect(held).toMatchObject({ state: 'queued' });
      expect(run(t.qc).state).toBe('running'); // C is not held behind it
      expect(svc.summary().queue.find((q) => q.jobId === t.y)?.heldBy).toEqual({ company: 'Acme' });
      const pendingRow = () => svc.summary().finished.filter((v) => v.jobId === t.y && v.reason === 'copy-pending');
      expect(pendingRow()).toHaveLength(1); // while held, the Finished row says why
      await svc.stop(t.qc);
      await svc.stop(t.qc);
      await flush();
      expect(run(held.id).state).toBe('queued'); // a free slot does not start it while X waits
      svc.confirm(t.xr, sent);
      if (sent) await until(() => run(held.id).state === 'closed', 'closed copy-applied');
      else await until(() => run(held.id).state === 'running', 'y started again');
      expect(run(held.id)).toMatchObject(sent ? { state: 'closed', reason: 'copy-applied' } : { state: 'running' });
      expect(pendingRow()).toEqual([]); // the run it was put back as has settled: its own row (or the Now card) tells the rest
      if (sent) expect(JSON.parse(run(held.id).fieldsJson!).appliedBefore).toBe(t.x);
    });

    it('a job that left the Inbox meanwhile is not queued again', async () => {
      const t = await landedOnPending();
      f.handle.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, t.y)).run();
      await runners[0].close('copy-pending');
      await flush();
      expect(open(t.y)).toEqual([]);
    });
  });

  it.each([true, false])('pending (Yes=%s): while the other job only waits on "Did it go through?" the run stays queued and the next starts; Yes closes it, No starts it', async (sent) => {
    svc.setPaused(true);
    const [a, b] = pair();
    const c = job();
    role(c, 'Other');
    const [qb, qc] = svc.enqueue([b, c]).queued.map((q) => q.runId); // queued before a's run reaches confirm
    const ac = f.handle.db.insert(applyRuns).values({ jobId: a, state: 'confirm', createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;
    svc.setPaused(false);
    await flush();
    expect(run(qb).state).toBe('queued');
    expect(run(qc).state).toBe('running'); // no spin on the pending row
    await svc.stop(qc);
    await svc.stop(qc); // closed: the slot is free
    await flush();
    expect(run(qb).state).toBe('queued');
    svc.confirm(ac, sent);
    if (sent) await until(() => run(qb).state === 'closed', 'closed copy-applied');
    else await until(() => run(qb).state === 'running', 'b started');
    expect(run(qb)).toMatchObject(sent ? { state: 'closed', reason: 'copy-applied' } : { state: 'running' });
  });
});

describe('attach a file', () => {
  const CV = Buffer.from('%PDF-cv');
  const started = async () => {
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    runners[0].control = 'user'; // a file is asked of the user who drives
    return runId;
  };
  const hostile = 'Résumé -Nguyễn $x|[a]*\n.pdf';

  it('hands the runner the file under its base name, and the answer back', async () => {
    const runId = await started();
    const p = svc.attach(runId, { originalname: `../../${hostile}`, mimetype: 'application/pdf', buffer: CV }, new AbortController().signal);
    await flush();
    expect(runners[0].got).toMatchObject({ name: hostile, mimeType: 'application/pdf', buffer: CV, saved: false }); // the user chose it
    runners[0].attachResult = { refused: 'bad' };
    runners[0].finishAttach();
    expect(await p).toEqual({ refused: 'bad' });
  });

  it('the saved resume is read from the profile and typed by its extension; a gone file is 409', async () => {
    const runId = await started();
    f.handle.db.update(profile).set({ resumeFile: 'Ada_CV.pdf' }).where(eq(profile.id, 1)).run();
    mkdirSync(join(f.home, 'resume'), { recursive: true });
    writeFileSync(join(f.home, 'resume', 'Ada_CV.pdf'), CV);
    const p = svc.attach(runId, { saved: true }, new AbortController().signal);
    await flush();
    expect(runners[0].got).toMatchObject({ name: 'Ada_CV.pdf', mimeType: 'application/pdf', buffer: CV, saved: true }); // the app chose it
    runners[0].finishAttach();
    await p;
    rmSync(join(f.home, 'resume', 'Ada_CV.pdf'));
    await expect(svc.attach(runId, { saved: true }, new AbortController().signal)).rejects.toThrow('Your saved resume is missing.');
    f.handle.db.update(profile).set({ resumeFile: null }).where(eq(profile.id, 1)).run();
    await expect(svc.attach(runId, { saved: true }, new AbortController().signal)).rejects.toThrow('Your saved resume is missing.');
  });

  it('refuses with the runner reason as a 409: nothing asked (the agent has control), busy, the page moved', async () => {
    const runId = await started();
    const go = () => svc.attach(runId, { originalname: 'a.pdf', mimetype: 'application/pdf', buffer: CV }, new AbortController().signal);
    for (const [code, text] of [['no-ask', 'There is no file to attach right now.'], ['busy', 'Attaching your file…'], ['page-changed', 'The page changed; take control and attach it there.']] as const) {
      runners[0].attachFails = code;
      const e = await go().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ConflictException);
      expect((e as ConflictException).message).toBe(text);
    }
    await expect(svc.attach(runId + 1000, { saved: true }, new AbortController().signal)).rejects.toBeInstanceOf(NotFoundException); // no such run: 404 like every run route
  });

  it('only a run the user drives, or one stopped on needs-file, is asked for a file: every other state is 409 before the runner is reached', async () => {
    const runId = await started();
    const go = () => svc.attach(runId, { originalname: 'a.pdf', mimetype: 'x', buffer: CV }, new AbortController().signal);
    runners[0].control = 'agent';
    const no = async (what: string) => {
      const e = await go().catch((x: unknown) => x);
      expect([what, (e as Error).message, runners[0].got]).toEqual([what, 'There is no file to attach right now.', null]);
    };
    await no('running, agent in control');
    host(1).setState('waiting', { turn: 'question' });
    await no('waiting');
    host(1).setState('review');
    await no('review');
    host(1).setState('stopped', { reason: 'by-you' });
    await no('stopped by you');
    host(1).setState('stopped', { reason: 'unreachable' });
    await no('stopped unreachable');
    host(1).setState('stopped', { reason: 'needs-file' });
    const p = go(); // the one stopped state that asks
    await flush();
    expect(runners[0].got).not.toBeNull();
    runners[0].finishAttach();
    await p;
  });

  it('a file sent to a known run that is not the live one is 409 while another run is live, and the live runner is not reached', async () => {
    const [live, queued] = svc.enqueue([job(), job()]).queued.map((q) => q.runId);
    await flush();
    runners[0].control = 'user';
    const e = await svc.attach(queued, { originalname: 'a.pdf', mimetype: 'x', buffer: CV }, new AbortController().signal).catch((x: unknown) => x);
    expect([e instanceof ConflictException, (e as Error).message, runners[0].got]).toEqual([true, 'There is no file to attach right now.', null]);
    expect(live).not.toBe(queued);
  });

  it('a hand-back deciding is not asking: 409 "no file", not "Attaching your file"', async () => {
    const runId = await started();
    host(1).setState('stopped', { reason: 'needs-file' });
    (runners[0] as unknown as { page: unknown }).page = {};
    await svc.control(runId, false); // Try again: the hand-back is deciding
    await expect(svc.attach(runId, { saved: true }, new AbortController().signal)).rejects.toThrow('There is no file to attach right now.');
    expect(runners[0].got).toBeNull();
  });

  it('a name with no base name is 400 and the runner is not reached', async () => {
    const runId = await started();
    for (const originalname of ['', '/']) {
      const e = await svc.attach(runId, { originalname, mimetype: 'x', buffer: CV }, new AbortController().signal).catch((x: unknown) => x);
      expect([originalname, e instanceof BadRequestException, (e as Error).message]).toEqual([originalname, true, 'Choose a file to attach.']);
    }
    expect(runners[0].got).toBeNull();
  });

  it('the saved resume\'s stored name is cut to its base name before it is joined (a name that points out of the folder reads nothing)', async () => {
    const runId = await started();
    writeFileSync(join(f.home, 'secret.pdf'), CV);
    mkdirSync(join(f.home, 'resume'), { recursive: true });
    f.handle.db.update(profile).set({ resumeFile: '../secret.pdf' }).where(eq(profile.id, 1)).run();
    await expect(svc.attach(runId, { saved: true }, new AbortController().signal)).rejects.toThrow('Your saved resume is missing.');
    expect(runners[0].got).toBeNull();
  });

  const abortable = (r: FakeRunner) => (r.attach = (_file, signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))));

  it('the run ending while the page is awaited is a 409 in the run\'s words, not a 500', async () => {
    const runId = await started();
    abortable(runners[0]);
    const caught = svc.attach(runId, { originalname: 'a.pdf', mimetype: 'x', buffer: CV }, new AbortController().signal).catch((e: unknown) => e);
    await flush();
    await svc.stop(runId);
    await svc.stop(runId); // closes the run, which leaves the slot and ends the attach
    const e = await caught;
    expect(e).toBeInstanceOf(ConflictException);
    expect((e as Error).message).toBe('The run ended before the file was attached.');
  });

  it('the caller leaving while the page is awaited is the same 409, never the bare AbortError', async () => {
    const runId = await started();
    abortable(runners[0]);
    const ac = new AbortController();
    const gone = svc.attach(runId, { originalname: 'a.pdf', mimetype: 'x', buffer: CV }, ac.signal).catch((e: unknown) => e);
    await flush();
    ac.abort();
    const e = await gone;
    expect(e).toBeInstanceOf(ConflictException);
    expect((e as Error).message).toBe('The run ended before the file was attached.');
  });

  it('an error that is not the runner\'s refusal passes through unchanged', async () => {
    const runId = await started();
    runners[0].attach = () => Promise.reject(new Error('boom'));
    await expect(svc.attach(runId, { originalname: 'a.pdf', mimetype: 'x', buffer: CV }, new AbortController().signal)).rejects.toThrow('boom');
  });

  it('Take control and Hand back are 409 while it attaches, and work again after', async () => {
    const runId = await started();
    const p = svc.attach(runId, { originalname: 'a.pdf', mimetype: 'application/pdf', buffer: CV }, new AbortController().signal);
    await flush();
    await expect(svc.control(runId, true)).rejects.toThrow('Attaching your file…');
    await expect(svc.control(runId, false)).rejects.toThrow('Attaching your file…');
    expect(runners[0].calls).not.toContain('take');
    expect(runners[0].calls).not.toContain('handBack');
    runners[0].finishAttach();
    await p;
    await svc.control(runId, true);
    expect(runners[0].calls).toContain('take');
  });

  it('the run ending aborts the attach waiting on the page; the caller\'s signal reaches it too', async () => {
    const runId = await started();
    const ac = new AbortController();
    const p = svc.attach(runId, { originalname: 'a.pdf', mimetype: 'x', buffer: CV }, ac.signal);
    await flush();
    const sig = runners[0].got!.signal;
    expect(sig.aborted).toBe(false);
    ac.abort();
    expect(sig.aborted).toBe(true);
    runners[0].finishAttach();
    await p;
    const q = svc.attach(runId, { originalname: 'a.pdf', mimetype: 'x', buffer: CV }, new AbortController().signal);
    await flush();
    const sig2 = runners[0].got!.signal;
    await svc.stop(runId);
    await svc.stop(runId); // closes the run, which leaves the slot
    expect(sig2.aborted).toBe(true);
    runners[0].finishAttach();
    await q;
  });

  it('counts as the user\'s last action: closeAt moves out at its start and again at its end', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    const t0 = Date.now();
    await svc.stop(runId);
    runners[0].control = 'user';
    expect(svc.detail(runId).closeAt).toBe(new Date(t0 + 300).toISOString());
    await vi.advanceTimersByTimeAsync(200);
    const p = svc.attach(runId, { originalname: 'a.pdf', mimetype: 'x', buffer: CV }, new AbortController().signal);
    await flush();
    expect(svc.detail(runId).closeAt).toBe(new Date(t0 + 200 + 300).toISOString()); // start
    await vi.advanceTimersByTimeAsync(250);
    runners[0].finishAttach();
    await p;
    expect(svc.detail(runId).closeAt).toBe(new Date(t0 + 450 + 300).toISOString()); // end
    await svc.stop(runId); // leave a clean slot for afterEach
  });

  it('an attach that ends after the run left the slot arms no timer on the dead run', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.stop(runId);
    runners[0].control = 'user';
    const p = svc.attach(runId, { originalname: 'a.pdf', mimetype: 'x', buffer: CV }, new AbortController().signal);
    await flush();
    await svc.stop(runId); // closes the run
    runners[0].finishAttach();
    await p;
    await vi.advanceTimersByTimeAsync(1000);
    expect(runners[0].calls.filter((c) => c.startsWith('close'))).toEqual(['close closed-by-you']);
  });

  it('detail carries the ask and the saved resume name (null when none), the run view when no runner has one', async () => {
    const runId = await started();
    expect(svc.detail(runId)).toMatchObject({ ask: null, savedResume: null });
    runners[0].ask = { key: 'k', label: 'Resume', resume: true, from: 'page', seq: 1 };
    f.handle.db.update(profile).set({ resumeFile: 'Ada_CV.pdf' }).where(eq(profile.id, 1)).run();
    mkdirSync(join(f.home, 'resume'), { recursive: true });
    writeFileSync(join(f.home, 'resume', 'Ada_CV.pdf'), CV);
    expect(svc.detail(runId)).toMatchObject({ ask: { key: 'k', label: 'Resume', resume: true, from: 'page', seq: 1 }, savedResume: 'Ada_CV.pdf' });
  });
});

describe('the file applications get (backlog 246)', () => {
  /** An uploaded resume on disk and an approved copy, with the switch `enabled`. */
  const resumes246 = (enabled: boolean) => {
    mkdirSync(join(f.home, 'resume'), { recursive: true });
    writeFileSync(join(f.home, 'resume', 'Ada_CV.pdf'), '%PDF-up');
    f.handle.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Alex Doe', basicsConfirmed: true }), resumeFile: 'Ada_CV.pdf', resumeText: 'UPLOADED' }).where(eq(profile.id, 1)).run();
    f.handle.db.insert(resumes).values({ jobId: null, approvedJson: '{}', approvedText: 'GENERAL', approvedPdf: Buffer.from('%PDF-g'), approvedHash: 'x', approvedAt: new Date(5), updatedAt: new Date(5) }).run();
    putCareer(f.handle, { enabled });
  };
  const started = async () => {
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    runners[0].control = 'user';
    return runId;
  };

  it.each([
    [true, 'AD-Resume.pdf', '%PDF-g', 'GENERAL', 'general'],
    [false, 'Ada_CV.pdf', '%PDF-up', 'UPLOADED', 'uploaded'],
  ])('switch %s: a run gets the file and the text of the same resume (I1, I9)', async (enabled, name, bytes, text, source) => {
    resumes246(enabled);
    await started();
    const p = host(1).profile();
    expect([p.resume?.name, p.resume?.buffer.toString(), p.resumeText, p.resumeSource]).toEqual([name, bytes, text, source]);
  });

  it('a stored file that is gone keeps its name for the run, which stops on it, and on the label', async () => {
    resumes246(false);
    rmSync(join(f.home, 'resume', 'Ada_CV.pdf'));
    const runId = await started();
    expect(host(1).profile()).toMatchObject({ resume: null, resumeName: 'Ada_CV.pdf' });
    expect(host(1).resumeName()).toBe('Ada_CV.pdf');
    expect(svc.detail(runId).savedResume).toBe('Ada_CV.pdf');
  });

  it('attach with the saved resume sends the approved copy while on, and logs which resume', async () => {
    resumes246(true);
    const runId = await started();
    const logged = vi.spyOn(Logger.prototype, 'log');
    const p = svc.attach(runId, { saved: true }, new AbortController().signal);
    await flush();
    expect(runners[0].got).toMatchObject({ name: 'AD-Resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-g'), saved: true });
    expect(logged.mock.calls.map(([m]) => m)).toContainEqual({ event: 'resume-source', source: 'general' });
    runners[0].finishAttach();
    await p;
  });

  it('detail names the file applications get', async () => {
    resumes246(true);
    const runId = await started();
    expect(svc.detail(runId).savedResume).toBe('AD-Resume.pdf');
    putCareer(f.handle, { enabled: false });
    expect(svc.detail(runId).savedResume).toBe('Ada_CV.pdf');
  });
});

describe('the Greenhouse login guard (I14)', () => {
  const guard = () => svc.loginGuard();
  const settled = async (p: Promise<unknown>) => {
    let state = 'pending';
    p.then(() => (state = 'granted'), () => (state = 'rejected'));
    await flush();
    return state;
  };
  const ac = () => new AbortController();

  it('the summary says a sign-in holds the browser only while it does', async () => {
    expect(svc.summary().signIn).toBeUndefined();
    const release = await guard().acquire('view', ac().signal);
    expect(svc.summary().signIn).toBe(true);
    release();
    expect(svc.summary().signIn).toBeUndefined();
  });

  it('a run queued while the login is held does not start; it starts at the release', async () => {
    const release = await guard().acquire('view', ac().signal);
    const { queued } = svc.enqueue([job()]);
    await flush();
    expect(run(queued[0].runId).state).toBe('queued');
    expect(runners).toHaveLength(0);
    release();
    await flush();
    expect(run(queued[0].runId).state).toBe('running');
  });

  it('the view waits while a run is live (busy), is granted when the run is gone, and the run behind it then waits', async () => {
    const { queued } = svc.enqueue([job()]);
    await flush();
    expect(guard().busy).toBe(true);
    const p = guard().acquire('view', ac().signal);
    expect(await settled(p)).toBe('pending');
    await svc.stop(queued[0].runId);
    await svc.close(queued[0].runId);
    expect(await settled(p)).toBe('granted');
    const next = svc.enqueue([job()]).queued[0].runId;
    await flush();
    expect(run(next).state).toBe('queued'); // the login holds the browser
    (await p)();
    await flush();
    expect(run(next).state).toBe('running');
  });

  it('the view waits while a chore runs, and is granted when it ends', async () => {
    let finish: () => void = () => undefined;
    closeHook = () => new Promise<void>((r) => (finish = r)); // the reset after a run: slow
    const { queued } = svc.enqueue([job()]);
    await flush();
    host(1).setState('confirm');
    await flush();
    expect(run(queued[0].runId).state).toBe('confirm'); // no run live, the reset chore runs
    expect(guard().busy).toBe(true);
    const p = guard().acquire('view', ac().signal);
    expect(await settled(p)).toBe('pending');
    finish();
    expect(await settled(p)).toBe('granted');
  });

  it('a No at confirm while the login is held runs no cleanup until it is released (design review r2)', async () => {
    const { queued } = svc.enqueue([job()]);
    await flush();
    host(1).setState('confirm');
    await flush();
    const release = await guard().acquire('view', ac().signal);
    svc.confirm(queued[0].runId, false);
    expect(guard().holderLabels()).toEqual(['view']); // no cleanup chore holds the browser beside the login (read before it could finish)
    await flush();
    await new Promise((r) => setTimeout(r, 50));
    expect(runners[0].calls).not.toContain('close not-sent');
    release();
    await flush();
    expect(runners[0].calls).toContain('close not-sent');
  });

  it('holds are exclusive and ordered: a second acquire waits for the first release; an aborted wait leaves the line without blocking the third', async () => {
    const first = await guard().acquire('a', ac().signal);
    const second = ac();
    const secondP = guard().acquire('b', second.signal);
    const thirdP = guard().acquire('c', ac().signal);
    expect(await settled(secondP)).toBe('pending');
    second.abort(new Error('gone'));
    expect(await settled(secondP)).toBe('rejected');
    expect(await settled(thirdP)).toBe('pending'); // still behind the first
    first();
    expect(await settled(thirdP)).toBe('granted');
    first(); // a second release of the same hold changes nothing: the third still holds
    const { queued } = svc.enqueue([job()]);
    await flush();
    expect(run(queued[0].runId).state).toBe('queued');
  });

  it('an already-aborted signal is refused at once and holds nothing', async () => {
    const a = ac();
    a.abort(new Error('gone'));
    expect(await settled(guard().acquire('x', a.signal))).toBe('rejected');
    const { queued } = svc.enqueue([job()]);
    await flush();
    expect(run(queued[0].runId).state).toBe('running');
  });

  describe('the Greenhouse view on this guard', () => {
    const viewerOf = () => new GreenhouseViewer(svc, { reset: vi.fn(), armUser: vi.fn(), noteUserAction: vi.fn(), closeUser: vi.fn() } as unknown as Gate, {} as ProfileService);
    afterEach(() => vi.useRealTimers());

    it('waits behind a live run (state waiting); closed while waiting it leaves the line and holds nothing', async () => {
      const { queued } = svc.enqueue([job()]);
      await flush();
      const viewer = viewerOf();
      viewer.start();
      await flush();
      expect(await viewer.frame(0)).toMatchObject({ state: 'starting', waiting: true });
      await viewer.close('delete');
      expect(await viewer.frame(0)).toMatchObject({ state: 'closed', reason: 'delete' });
      const next = svc.enqueue([job()]).queued[0].runId;
      await svc.stop(queued[0].runId);
      await svc.close(queued[0].runId);
      await flush();
      expect(run(next).state).toBe('running'); // no hold was left behind
    });

    it('waits while a chore runs, then proceeds to open', async () => {
      let finish: () => void = () => undefined;
      closeHook = () => new Promise<void>((r) => (finish = r));
      svc.enqueue([job()]);
      await flush();
      host(1).setState('confirm');
      await flush();
      const viewer = viewerOf();
      viewer.start();
      await flush();
      expect(await viewer.frame(0)).toMatchObject({ state: 'starting', waiting: true });
      finish();
      await flush();
      expect(await viewer.frame(0)).not.toHaveProperty('waiting'); // granted: it went on to open the page
      await viewer.close('delete');
    });
  });

  it('busy covers another login hold, and holderLabels names every holder', async () => {
    expect(guard().holderLabels()).toEqual([]);
    const first = await guard().acquire('check', ac().signal);
    expect([guard().busy, guard().holderLabels()]).toEqual([true, ['check']]);
    first();
    expect([guard().busy, guard().holderLabels()]).toEqual([false, []]);
    svc.enqueue([job()]);
    await flush();
    expect(guard().holderLabels()).toEqual(['run']);
  });

  it('the release queues the reset before it ticks: a run waiting behind the hold starts only after the browser closed', async () => {
    let finishClose: () => void = () => undefined;
    await svc.context();
    const release = await guard().acquire('logout', ac().signal);
    const { queued } = svc.enqueue([job()]);
    closeHook = () => (closes++, new Promise<void>((r) => (finishClose = r)));
    release();
    await flush();
    expect(closes).toBe(1);
    expect(run(queued[0].runId).state).toBe('queued'); // the close is still running: nothing started on the browser
    finishClose();
    await flush();
    expect(run(queued[0].runId).state).toBe('running');
    expect(closes).toBe(1);
  });

  it('a force-closed browser is not reset again at the release (its context is gone)', async () => {
    closeHook = () => (closes++, Promise.resolve());
    await svc.context();
    const release = await guard().acquire('check', ac().signal);
    await svc.closeBrowser();
    release();
    await flush();
    expect(closes).toBe(1);
  });

  describe('a frozen Chrome under the Greenhouse logout (real service, real hold)', () => {
    const FAKE = { toFake: ['setTimeout', 'clearTimeout'] as ('setTimeout' | 'clearTimeout')[] };
    it('is bounded at 60 s, the browser is closed, and the run queued behind the hold then starts', async () => {
      vi.useFakeTimers(FAKE);
      const profile = new ProfileService(f.handle, {} as never, f.home);
      profile.addGreenhouse();
      profile.setGreenhouse('ok');
      const ints = new IntegrationsService(profile, new LinkedinLane(), {} as never, { read: async () => ({ text: '' }) }, { state: 'none' } as never, svc, { state: 'none', selfUrl: 'x' } as never);
      closeHook = () => (closes++, Promise.resolve());
      ctxHangs = true;
      const out = ints.greenhouseLogout().then(() => 'done', (e: Error) => e.message);
      const { queued } = svc.enqueue([job()]);
      await vi.advanceTimersByTimeAsync(59_000);
      expect(run(queued[0].runId).state).toBe('queued');
      ctxHangs = false; // the new Chrome after the kill starts fine
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await out).toBe(GREENHOUSE_COPY.logout);
      await vi.advanceTimersByTimeAsync(100);
      await flush();
      expect(closes).toBe(1);
      expect(run(queued[0].runId).state).toBe('running');
      expect(profile.greenhouse().login.state).toBe('ok');
    });
  });

  it('the release closes the browser the sign-in used (session files go), and a release with no browser used closes nothing', async () => {
    closeHook = () => (closes++, Promise.resolve());
    (await guard().acquire('idle', ac().signal))();
    await flush();
    expect(closes).toBe(0);
    await svc.context();
    (await guard().acquire('view', ac().signal))();
    await flush();
    expect(closes).toBe(1);
  });
});

describe('a malformed stored run record is treated as empty', () => {
  const BAD = ['{bad json', '[1,', '[1]', '"text"', 'null'];
  const rowOf = (jobId: number, state: string, fieldsJson: string | null, stepsJson: string | null = null) =>
    f.handle.db.insert(applyRuns).values({ jobId, state, fieldsJson, stepsJson, endedAt: new Date(), createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;

  it.each(BAD)('summary and detail answer a run whose fields_json is %s', (bad) => {
    const id = rowOf(job(), 'closed', bad);
    const view = svc.summary().finished.find((v) => v.id === id);
    expect(view).toMatchObject({ filled: false, line: '' });
    expect(svc.detail(id)).toMatchObject({ record: null, steps: [], filled: false, host: null });
  });

  it.each(BAD)('summary and detail answer a run whose steps_json is %s', (bad) => {
    const id = rowOf(job(), 'closed', JSON.stringify({ filled: true }), bad);
    expect(svc.summary().finished.find((v) => v.id === id)).toMatchObject({ filled: true, line: '' });
    expect(svc.detail(id).steps).toEqual([]);
  });

  it('a good row beside a bad one is read as before', () => {
    const bad = rowOf(job(), 'closed', '{bad json');
    const good = rowOf(job(), 'closed', JSON.stringify({ filled: true, host: 'ok.example' }), JSON.stringify([{ at: '2026-11-28T10:47:00.000Z', kind: 'ok', text: 'Opened' }]));
    const done = svc.summary().finished;
    expect(done.find((v) => v.id === bad)?.filled).toBe(false);
    expect(done.find((v) => v.id === good)).toMatchObject({ filled: true, line: 'Opened' });
  });

  it('boot: a slot run with malformed fields_json is not maybeSent, so it closes restart; a maybeSent one still asks', () => {
    svc.onModuleDestroy();
    f.handle.sqlite.exec('DROP INDEX apply_runs_one_slot');
    const bad = rowOf(job(), 'running', '{bad json');
    const sent = rowOf(job(), 'running', JSON.stringify({ maybeSent: true }));
    svc.boot();
    expect([run(bad).state, run(bad).reason]).toEqual(['closed', 'restart']);
    expect([run(sent).state, run(sent).reason]).toEqual(['confirm', null]);
  });

  it('clearStored: a closed row with malformed fields_json is skipped; the good row beside it is still cleared', async () => {
    const bad = rowOf(job(), 'closed', '[1,');
    const good = rowOf(job(), 'closed', JSON.stringify({ filled: true, cleanup: ['https://acme.example'] }));
    origins = [];
    await (svc as unknown as { clearStored: () => Promise<void> }).clearStored();
    expect(cleared).toEqual(['https://acme.example']);
    expect(run(bad).fieldsJson).toBe('[1,');
    expect(JSON.parse(run(good).fieldsJson!).cleanup).toEqual([]);
  });

  it('firstForEmployer: a submitted row with malformed fields_json counts for nothing', async () => {
    const mine = job();
    svc.enqueue([mine]);
    await flush();
    rowOf(job(), 'submitted', '{bad json');
    rowOf(mine, 'submitted', '[1,');
    expect(host(1).firstForEmployer('jobs.acme.example')).toBe(true);
    rowOf(mine, 'submitted', JSON.stringify({ host: 'jobs.acme.example' }));
    expect(host(1).firstForEmployer('jobs.acme.example')).toBe(false);
  });
});

describe('a wrong-shaped stored run record is normalized', () => {
  const rowOf = (jobId: number, state: string, fieldsJson: string | null, stepsJson: string | null = null) =>
    f.handle.db.insert(applyRuns).values({ jobId, state, fieldsJson, stepsJson, endedAt: new Date(), createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;
  const DEFAULT = { host: '', pages: 1, fields: [], answered: 0, tookControl: 0, confirmation: null, sent: [] };

  it.each([
    ['{}', DEFAULT],
    ['{"fields":"x"}', DEFAULT],
    ['{"confirmation":5}', DEFAULT],
    ['{"host":3,"pages":"2","answered":null,"sent":{}}', DEFAULT],
    ['{"fields":[{"label":"a"},[1],{"page":1,"label":"Email","value":"a@b.c","source":"profile"}],"confirmation":"Thanks"}', { ...DEFAULT, confirmation: 'Thanks', fields: [{ page: 1, label: 'Email', value: 'a@b.c', source: 'profile' }] }],
  ])('detail.record for fields_json %s', (v, record) => {
    expect(svc.detail(rowOf(job(), 'closed', v)).record).toEqual(record);
  });

  it.each([['{}'], ['[{}]'], ['[[1]]'], ['[{"kind":"ok","at":"t","text":{"a":1}}]'], ['[{"kind":"zzz","at":"t","text":"t"}]'], ['[{"text":{}}]']])('steps_json %s gives no steps and an empty line', (v) => {
    const id = rowOf(job(), 'closed', null, v);
    expect(svc.detail(id).steps).toEqual([]);
    expect(svc.summary().finished.find((x) => x.id === id)?.line).toBe('');
  });

  it('keeps a well-formed step beside bad ones', () => {
    const ok = { at: '2026-11-28T10:47:00.000Z', kind: 'ok', text: 'Opened' };
    expect(svc.detail(rowOf(job(), 'closed', null, JSON.stringify([{}, ok, [1]]))).steps).toEqual([ok]);
  });

  it.each([['{"cleanup":"x"}'], ['{"cleanup":"[\\"https://zz.example\\"]"}'], ['{"cleanup":{"a":1}}'], ['{"cleanup":5}']])('clearStored: a row with fields_json %s does not stop the good row beside it being cleared', async (v) => {
    const bad = rowOf(job(), 'closed', v);
    const good = rowOf(job(), 'closed', JSON.stringify({ filled: true, cleanup: ['https://acme.example'] }));
    await (svc as unknown as { clearStored: () => Promise<void> }).clearStored();
    expect(cleared).toEqual(['https://acme.example']);
    expect(JSON.parse(run(good).fieldsJson!).cleanup).toEqual([]);
    expect(run(bad).fieldsJson).toBe(v);
  });

  it('clearStored: a row with a string and a row with a good array in the other order still clears the good one, and leaves the bad row untouched', async () => {
    const good = rowOf(job(), 'closed', JSON.stringify({ filled: true, cleanup: ['https://acme.example'] }));
    const badJson = '{"cleanup":"[\\"https://zz.example\\"]"}';
    const bad = rowOf(job(), 'closed', badJson);
    await (svc as unknown as { clearStored: () => Promise<void> }).clearStored();
    expect(cleared).toEqual(['https://acme.example']);
    expect(JSON.parse(run(good).fieldsJson!).cleanup).toEqual([]);
    expect(run(bad).fieldsJson).toBe(badJson);
  });

  it('clearStored: a non-string origin in cleanup is dropped, never passed to the browser; the good row beside it is still cleared', async () => {
    const bad = rowOf(job(), 'closed', '{"cleanup":[5]}');
    const good = rowOf(job(), 'closed', JSON.stringify({ filled: true, cleanup: ['https://acme.example'] }));
    await (svc as unknown as { clearStored: () => Promise<void> }).clearStored();
    expect(cleared).toEqual(['https://acme.example']);
    expect(JSON.parse(run(good).fieldsJson!).cleanup).toEqual([]);
    expect(JSON.parse(run(bad).fieldsJson!).cleanup).toEqual([]);
  });

  it.each(['{bad json', '[1,', '[1]', '"text"', 'null'])('a malformed fields_json %s has no record on the run, as on the job page; the download is a 404', (v) => {
    expect(svc.detail(rowOf(job(), 'closed', v)).record).toBeNull();
  });

  it('a stored row without fields_json has no record', () => {
    expect(svc.detail(rowOf(job(), 'closed', null)).record).toBeNull();
  });
});


describe('a stored run record rewritten by the service loses nothing it had', () => {
  const rowOf = (jobId: number, state: string, fieldsJson: string) =>
    f.handle.db.insert(applyRuns).values({ jobId, state, fieldsJson, endedAt: new Date(), createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;

  it('an unknown key survives a restart then a Yes (confirm -> markSubmitted rewrite)', () => {
    svc.onModuleDestroy();
    f.handle.sqlite.exec('DROP INDEX apply_runs_one_slot');
    const id = rowOf(job(), 'running', JSON.stringify({ maybeSent: true, companyKey: 'acme', host: 'jobs.acme.example', futureKey: 'kept' }));
    svc.boot();
    expect(run(id).state).toBe('confirm');
    svc.confirm(id, true);
    const stored = JSON.parse(run(id).fieldsJson!);
    expect(stored.companyKey).toBe('acme');
    expect(stored.futureKey).toBe('kept');
  });

  it('companyKey survives the same rewrite ', () => {
    svc.onModuleDestroy();
    f.handle.sqlite.exec('DROP INDEX apply_runs_one_slot');
    const id = rowOf(job(), 'running', JSON.stringify({ maybeSent: true, companyKey: 'acme', host: 'jobs.acme.example' }));
    svc.boot();
    svc.confirm(id, true);
    expect(JSON.parse(run(id).fieldsJson!).companyKey).toBe('acme');
  });

  it('an unknown key survives a cleanup write-back, and a stored step keeps its extra keys', async () => {
    const id = rowOf(job(), 'closed', JSON.stringify({ filled: true, cleanup: ['https://acme.example'], companyKey: 'acme', futureKey: { a: 1 } }));
    await (svc as unknown as { clearStored: () => Promise<void> }).clearStored();
    expect(JSON.parse(run(id).fieldsJson!)).toMatchObject({ cleanup: [], companyKey: 'acme', futureKey: { a: 1 }, filled: true });
  });

  it('a known key of the wrong type is dropped on rewrite while its neighbours stay', () => {
    svc.onModuleDestroy();
    f.handle.sqlite.exec('DROP INDEX apply_runs_one_slot');
    const id = rowOf(job(), 'running', JSON.stringify({ maybeSent: true, companyKey: 5, futureKey: 'kept' }));
    svc.boot();
    svc.confirm(id, true);
    const stored = JSON.parse(run(id).fieldsJson!);
    expect(stored).not.toHaveProperty('companyKey');
    expect(stored.futureKey).toBe('kept');
  });

  const restartConfirm = (fields: Record<string, unknown>) => {
    svc.onModuleDestroy();
    f.handle.sqlite.exec('DROP INDEX apply_runs_one_slot');
    const id = rowOf(job(), 'running', JSON.stringify({ maybeSent: true, futureKey: 'kept', ...fields }));
    svc.boot();
    svc.confirm(id, true);
    return JSON.parse(run(id).fieldsJson!);
  };

  it('a valid appliedBefore, landedUrl and waitOn all survive the rewrite', () => {
    const other = job();
    expect(restartConfirm({ appliedBefore: other, landedUrl: 'https://emp.example/x', waitOn: other }))
      .toMatchObject({ appliedBefore: other, landedUrl: 'https://emp.example/x', waitOn: other, futureKey: 'kept' });
  });

  it.each([['appliedBefore', '7'], ['appliedBefore', null], ['landedUrl', 5], ['landedUrl', { a: 1 }], ['waitOn', '7'], ['waitOn', [7]]])('%s of the wrong type (%j) is dropped on rewrite while its neighbours stay', (key, bad) => {
    const stored = restartConfirm({ [key]: bad });
    expect(stored).not.toHaveProperty(key);
    expect(stored.futureKey).toBe('kept');
  });

  it('detail: a valid appliedBefore names the job; a wrong-typed one reads as none', () => {
    const other = job();
    seedRun(f, { jobId: other, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Staff Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null } });
    f.svc.setStatus(other, 'applied', 'user');
    expect(svc.detail(rowOf(job(), 'closed', JSON.stringify({ appliedBefore: other }))).appliedBefore).toMatchObject({ id: other });
    expect(svc.detail(rowOf(job(), 'closed', JSON.stringify({ appliedBefore: 'x' }))).appliedBefore).toBeNull();
  });
});

describe('a step kind that is an Object.prototype name', () => {
  const rowOf = (jobId: number, stepsJson: string) =>
    f.handle.db.insert(applyRuns).values({ jobId, state: 'closed', fieldsJson: null, stepsJson, endedAt: new Date(), createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;
  it.each(['toString', 'constructor', 'hasOwnProperty', '__proto__'])('kind %s is dropped like any unknown kind', (kind) => {
    const id = rowOf(job(), JSON.stringify([{ at: '2026-11-28T10:47:00.000Z', kind, text: 'x' }]));
    expect(svc.detail(id).steps).toEqual([]);
  });
});

describe('enabled (Labs: Apply for me)', () => {
  const OFF_TEXT = 'Apply for me is off. Turn it on in Settings, Labs.';
  const off = () => f.handle.db.update(profile).set({ applyEnabled: false }).where(eq(profile.id, 1)).run();
  const flag = () => f.handle.db.select().from(profile).where(eq(profile.id, 1)).get()!.applyEnabled;
  const rows = () => f.handle.db.select().from(applyRuns).all().map((r) => ({ ...r }));
  /** 1 live + 2 queued; returns their run ids (live first). */
  const three = async () => {
    const { queued } = svc.enqueue([job(), job(), job()]);
    await flush();
    return queued.map((q) => q.runId).sort((a, b) => a - b);
  };
  const refusal = async (p: Promise<unknown>) => {
    const e = await p.then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(ConflictException);
    return (e as ConflictException).getResponse() as { message: string; queued: number; live: number; ids: number[] };
  };

  it('I1 off: enqueue and startOver refuse with the off text; tick starts nothing; requeueHeld closes the held run as removed', async () => {
    const [a, b, c] = await three();
    expect(run(a).state).toBe('running');
    const j = run(c).jobId;
    off();
    expect(() => svc.enqueue([job()])).toThrow(OFF_TEXT);
    expect(() => svc.startOver(c)).toThrow(OFF_TEXT);
    // the live run ends while off: the next queued run must not start
    host(1).closed('closed-by-you');
    await flush();
    expect(rows().filter((r) => ['starting', 'running'].includes(r.state))).toEqual([]);
    expect(run(b).state).toBe('queued');
    // requeueHeld while off (a copy-pending close): no throw, the held run is born closed/removed
    const before = rows().length;
    (svc as unknown as { requeueHeld(j: number, w: number): void }).requeueHeld(j, 1);
    const added = rows().slice(before);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ state: 'closed', reason: 'removed' });
  });

  it('I3 turn-off with the ids of all 3: queued closed/removed, live closed/closed-by-you, slot free', async () => {
    const ids = await three();
    await expect(svc.setEnabled(false, ids)).resolves.toEqual({ removed: 2, liveEnd: 'closed' });
    expect(flag()).toBe(false);
    expect(ids.map((i) => [run(i).state, run(i).reason])).toEqual([['closed', 'closed-by-you'], ['closed', 'removed'], ['closed', 'removed']]);
    expect(svc.summary()).toMatchObject({ now: null, enabled: false });
    expect(log).toContain('1 close closed-by-you');
  });

  it('I2 an existing confirm row is untouched, and confirm() still answers while off', async () => {
    const [a, b, c] = await three();
    runners[0].maybeSent = true;
    await runners[0].close('closed-by-you'); // -> confirm, slot freed, the next run starts
    await flush();
    expect(run(a).state).toBe('confirm');
    expect(run(b).state).toBe('running');
    await expect(svc.setEnabled(false, [b, c])).resolves.toEqual({ removed: 1, liveEnd: 'closed' });
    expect(run(a)).toMatchObject({ state: 'confirm', reason: null });
    svc.confirm(a, false); // never gated
    expect(run(a).state).toBe('closed');
  });

  it('I2 a runner-only maybe-sent live run lands in confirm, liveEnd confirm; the queued rows still close', async () => {
    const [a, b, c] = await three();
    runners[0].stopToConfirm = true;
    await expect(svc.setEnabled(false, [a, b, c])).resolves.toEqual({ removed: 2, liveEnd: 'confirm' });
    expect(run(a).state).toBe('confirm');
    expect([run(b).state, run(c).state]).toEqual(['closed', 'closed']);
    expect(log).not.toContain('1 close closed-by-you');
    svc.confirm(a, true);
  });

  it('I3 a stop that changes nothing (close in flight) leaves the live run alone and reports its state', async () => {
    const ids = await three();
    runners[0].stopNoop = true;
    await expect(svc.setEnabled(false, ids)).resolves.toEqual({ removed: 2, liveEnd: 'running' });
    expect(run(ids[0]).state).toBe('running');
    expect(log).not.toContain('1 close closed-by-you');
  });

  it('I3 a live stop that throws after the off is saved: the live run lands in confirm (answerable), the slot is free, the flag and both queued closes survive, and it is logged', async () => {
    const ids = await three();
    runners[0].stopThrows = true;
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(svc.setEnabled(false, ids)).resolves.toEqual({ removed: 2, liveEnd: 'confirm' });
    expect(flag()).toBe(false);
    expect([run(ids[1]).state, run(ids[2]).state]).toEqual(['closed', 'closed']);
    expect(run(ids[0])).toMatchObject({ state: 'confirm', reason: null });
    expect(svc.summary().now).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'apply-disable-stop-failed', run: ids[0], error: 'browser gone' }));
    warn.mockRestore();
    // on again: the slot is free, so the next run starts; a second turn-off with a working stop closes it
    await svc.setEnabled(true);
    const j = job();
    const next = svc.enqueue([j]).queued[0].runId;
    await until(() => ['starting', 'running'].includes(run(next).state), 'the next run starts in the freed slot');
    runners[runners.length - 1].stopThrows = false;
    await expect(svc.setEnabled(false, [next])).resolves.toEqual({ removed: 0, liveEnd: 'closed' });
    await svc.setEnabled(true);
    const again = svc.enqueue([job()]).queued[0].runId;
    await until(() => ['starting', 'running'].includes(run(again).state), 'a third run starts after the second off');
    // the confirm row stays answerable
    svc.confirm(ids[0], false);
    expect(run(ids[0]).state).toBe('closed');
  });

  it('turning on logs apply-enabled', async () => {
    const info = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await svc.setEnabled(true);
    expect(info).toHaveBeenCalledWith({ event: 'apply-enabled' });
    info.mockRestore();
  });

  it('I4 off then on: apply details, settings and past rows are unchanged', async () => {
    const ids = await three();
    const prof = () => { const { applyEnabled: _e, ...rest } = f.handle.db.select().from(profile).where(eq(profile.id, 1)).get()!; return rest; };
    const before = prof();
    await svc.setEnabled(false, ids);
    const past = rows();
    await expect(svc.setEnabled(true)).resolves.toEqual({ removed: 0, liveEnd: null });
    expect(flag()).toBe(true);
    expect(prof()).toEqual(before);
    expect(rows()).toEqual(past);
  });

  it('I9 hung close: the request resolves, the row is closed, the slot is free; on + enqueue starts the next run', async () => {
    svc.onModuleDestroy();
    svc = build({ choreMs: 40 });
    const ids = await three();
    runners[0].closeHangs = true;
    await expect(svc.setEnabled(false, ids)).resolves.toMatchObject({ removed: 2, liveEnd: 'closed' });
    expect(run(ids[0])).toMatchObject({ state: 'closed', reason: 'closed-by-you' });
    expect(svc.summary().now).toBeNull();
    await svc.setEnabled(true);
    const j = job();
    svc.enqueue([j]);
    await until(() => runsOf(j).some((r) => r.state === 'starting' || r.state === 'running'), 'the next run starts after the chore bound');
  });

  it('I10 no stopRuns with a live run: 409 with counts and ids, nothing changed', async () => {
    const ids = await three();
    const before = rows();
    expect(await refusal(svc.setEnabled(false))).toMatchObject({ queued: 2, live: 1, ids: expect.arrayContaining(ids) });
    expect(flag()).toBe(true);
    expect(rows()).toEqual(before);
    expect(log).not.toContain('1 stop');
  });

  it('I10 ABA: shown [A,B]; A submits, B starts, C queued: 409 naming C, nothing changed', async () => {
    const [a, b] = await (async () => { const { queued } = svc.enqueue([job(), job()]); await flush(); return queued.map((q) => q.runId).sort((x, y) => x - y); })();
    host(1).closed('closed-by-you'); // A leaves, B starts
    await flush();
    const c = svc.enqueue([job()]).queued[0].runId;
    const before = rows();
    const body = await refusal(svc.setEnabled(false, [a, b]));
    expect(body.ids).toContain(c);
    expect(flag()).toBe(true);
    expect(rows()).toEqual(before);
  });

  it('I10 progress: shown [A,B]; A submits, B starts: succeeds', async () => {
    const [a, b] = await (async () => { const { queued } = svc.enqueue([job(), job()]); await flush(); return queued.map((q) => q.runId).sort((x, y) => x - y); })();
    host(1).closed('closed-by-you');
    await flush();
    await expect(svc.setEnabled(false, [a, b])).resolves.toEqual({ removed: 0, liveEnd: 'closed' });
    expect(run(b)).toMatchObject({ state: 'closed', reason: 'closed-by-you' });
  });

  it('on: writes the flag and lets tick start a queued run', async () => {
    const j = job();
    const q = svc.enqueue([j]).queued[0].runId;
    await flush();
    await svc.setEnabled(false, [q]); // closes it
    const j2 = job();
    f.handle.db.insert(applyRuns).values({ jobId: j2, state: 'queued', pos: 1, createdAt: new Date() }).run(); // a queued row that arrived while off
    await flush();
    expect(runsOf(j2)[0].state).toBe('queued');
    await svc.setEnabled(true);
    await flush();
    expect(runsOf(j2)[0].state).not.toBe('queued');
  });

  it('summary carries enabled', async () => {
    expect(svc.summary().enabled).toBe(true);
    await svc.setEnabled(false, []);
    expect(svc.summary().enabled).toBe(false);
  });
});

describe('a keep-open timeout close in flight keeps the slot (b49 FU4)', () => {
  /** Run A stopped, its keep-open timer fired, and its close is held by hand. */
  const closing = async (o: Partial<ApplyOpts> = {}, loaded: string[] = []) => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300, ...o });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    const r = runners[0];
    origins = loaded;
    if (loaded.length) host(1).step({ kind: 'ok', text: 'Opened' }); // the origins loaded so far go on the row
    r.holdClose = true;
    await svc.stop(runId);
    await vi.advanceTimersByTimeAsync(400);
    expect(r.calls).toContain('close timed-out');
    return { runId, settle: () => r.releaseClose() };
  };
  const closes = () => runners[0].calls.filter((c) => c.startsWith('close'));

  it('startOver while the close is in flight: the next run waits for it, and the close is not issued twice', async () => {
    const { runId, settle } = await closing();
    const next = svc.startOver(runId);
    await vi.advanceTimersByTimeAsync(50);
    expect(runners).toHaveLength(1); // no second browser on the profile
    expect(run(next).state).toBe('queued');
    expect(closes()).toEqual(['close timed-out']);
    settle();
    await vi.advanceTimersByTimeAsync(50);
    expect(runners).toHaveLength(2); // the close ended: the next run starts
  });

  it('turn-off while the close is in flight: it returns at once, and a run enqueued after turning on waits for the close', async () => {
    const { runId, settle } = await closing();
    const q = svc.enqueue([job()]).queued[0].runId;
    await expect(svc.setEnabled(false, [runId, q])).resolves.toEqual({ removed: 1, liveEnd: 'closed' }); // never awaited the close
    await svc.setEnabled(true);
    const c = svc.enqueue([job()]).queued[0].runId;
    await vi.advanceTimersByTimeAsync(50);
    expect(runners).toHaveLength(1);
    expect(run(c).state).toBe('queued');
    expect(closes()).toEqual(['close timed-out']);
    settle();
    await vi.advanceTimersByTimeAsync(50);
    expect(runners).toHaveLength(2);
  });

  it.each(['startOver', 'turnOff'])('%s: a close that never settles holds the slot only to the chore limit', async (path) => {
    const { runId } = await closing({ choreMs: 1000 });
    if (path === 'startOver') svc.startOver(runId);
    else {
      await svc.setEnabled(false, [runId]);
      await svc.setEnabled(true);
      svc.enqueue([job()]);
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(runners).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(runners).toHaveLength(2);
  });

  const cleanupOf = (id: number): string[] => JSON.parse(run(id).fieldsJson!).cleanup;
  /** Run A (origins on its row) whose close never settles, run B waiting at confirm with its own origins, then A's slot is freed. */
  const twoRuns = async (path: string) => {
    const { runId } = await closing({ choreMs: 1000 }, ['https://a.example']);
    const b = f.handle.db.insert(applyRuns).values({ jobId: job(), state: 'confirm', fieldsJson: JSON.stringify({ filled: true, cleanup: ['https://other.example'] }), createdAt: new Date() }).returning({ id: applyRuns.id }).get().id;
    if (path === 'startOver') svc.startOver(runId);
    else {
      await svc.setEnabled(false, [runId]);
      await svc.setEnabled(true);
      svc.enqueue([job()]);
    }
    return { runId, b };
  };

  it.each(['startOver', 'turnOff'])('%s: a close that times out queues its run\'s origins to be cleared before the next run, and only those', async (path) => {
    const { runId, b } = await twoRuns(path);
    await vi.advanceTimersByTimeAsync(500);
    expect(runners).toHaveLength(1);
    expect(cleared).toEqual([]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(runners).toHaveLength(2);
    expect(cleared).toEqual(['https://a.example']);
    expect(log.indexOf('clear https://a.example')).toBeLessThan(log.indexOf('2 run'));
    expect(cleanupOf(runId)).toEqual([]);
    expect(cleanupOf(b)).toEqual(['https://other.example']); // B is still open: its storage stays
  });

  it.each(['startOver', 'turnOff'])('%s: a clear that never settles times out once; the queue then moves on', async (path) => {
    const { runId } = await twoRuns(path);
    ctxHangs = true; // the clear's browser never answers
    await vi.advanceTimersByTimeAsync(1500); // the close times out, the clear starts
    expect(runners).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1500); // the clear times out: not queued again
    expect(runners).toHaveLength(2);
    expect(cleanupOf(runId)).toEqual(['https://a.example']); // kept for the next boot
  });

  it.each(['startOver', 'turnOff'])('%s: a clear whose browser answers after its chore timed out clears nothing under the next run', async (path) => {
    const { runId } = await twoRuns(path);
    let answer!: () => void;
    ctxHold = new Promise<void>((r) => (answer = r));
    await vi.advanceTimersByTimeAsync(3000); // the close times out, the clear waits on the browser and times out, run 2 starts
    expect(runners).toHaveLength(2);
    answer();
    await vi.advanceTimersByTimeAsync(500);
    expect(cleared).toEqual([]);
    expect(cleanupOf(runId)).toEqual(['https://a.example']); // kept for the next boot
  });

  /** Holds the fake Chrome's newPage and clearCookies until the returned call. */
  const holdAnswer = () => {
    let answer!: () => void;
    answerHold = new Promise<void>((r) => (answer = r));
    return () => answer();
  };
  const cookie = (name: string) => ({ name, value: '1', domain: 'a.example', path: '/', expires: -1 });

  it.each(['startOver', 'turnOff'])('%s: a late stored clear leaves the next run its context, and a session cookie that run sets is carried to run 3', async (path) => {
    await twoRuns(path);
    const answer = holdAnswer();
    await vi.advanceTimersByTimeAsync(3000); // the close times out, the clear waits on its page and times out, run 2 starts
    expect(runners).toHaveLength(2);
    const ctx = () => (svc as unknown as { ctx?: unknown }).ctx;
    const second = ctx();
    expect(second).toBeDefined();
    answer();
    await vi.advanceTimersByTimeAsync(100);
    expect(ctx()).toBe(second);
    jar = [cookie('sid')]; // run 2 signs in
    svc.enqueue([job()]);
    host(2).closed('crash');
    await vi.advanceTimersByTimeAsync(100);
    expect(runners).toHaveLength(3);
    expect(added).toEqual(['sid']);
  });

  it.each(['startOver', 'turnOff'])('%s: a stored clear whose page answers after its chore timed out clears nothing under the next run', async (path) => {
    const { runId } = await twoRuns(path);
    const answer = holdAnswer();
    await vi.advanceTimersByTimeAsync(3000);
    expect(runners).toHaveLength(2);
    answer();
    await vi.advanceTimersByTimeAsync(100);
    expect(cleared).toEqual([]);
    expect(cleanupOf(runId)).toEqual(['https://a.example']);
    expect(pages).toEqual({ open: 0, ever: 1 }); // its own page is closed
  });

  it.each(['startOver', 'turnOff'])('control, %s: a stored clear whose page answers slowly inside the bound clears', async (path) => {
    const { runId } = await twoRuns(path);
    const answer = holdAnswer();
    await vi.advanceTimersByTimeAsync(1500); // the close timed out; the clear waits on its page
    expect(pages.ever).toBe(1);
    expect(runners).toHaveLength(1);
    answer();
    await vi.advanceTimersByTimeAsync(100);
    expect(cleared).toEqual(['https://a.example']);
    expect(cleanupOf(runId)).toEqual([]);
    expect(runners).toHaveLength(2);
  });

  describe("a run's own close, on the real runner", () => {
    let real: ApplyRunner;
    /** Run A on the real runner with no Chrome: it filled a form on a.example, which set two cookies. The runs after it are fakes. */
    const start = async () => {
      svc.onModuleDestroy();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
      origins = ['https://a.example'];
      jar = [cookie('one'), cookie('two')];
      const gate = { origins: () => origins, passes: () => [], forget: () => undefined, dropBodies: () => undefined } as unknown as Gate;
      let first = true;
      svc = build({
        minuteMs: 300,
        choreMs: 1000,
        runner: (ro) => {
          if (!first) {
            runners.push(new FakeRunner(ro, log, runners.length + 2));
            return runners[runners.length - 1] as unknown as Runner;
          }
          first = false;
          real = new ApplyRunner({ ...ro, gate });
          Object.assign(real, {
            run: async () => {
              Object.assign(real, { ctx: await ro.context(), atFirstFill: [] });
              ro.host.setState('running');
              ro.host.step({ kind: 'ok', text: 'Opened' });
              return new Promise<void>(() => undefined);
            },
          });
          return real as unknown as Runner;
        },
      });
      const { runId } = svc.enqueue([job()]).queued[0];
      await flush();
      await svc.stop(runId);
      return runId;
    };
    /** Each way a chore gets to the run's close; every one leaves a run queued behind it. */
    const ways: [string, (runId: number) => Promise<void>][] = [
      ['Start over', async (runId) => void svc.startOver(runId)],
      ['Start over joining the keep-open close in flight', async (runId) => {
        await vi.advanceTimersByTimeAsync(400);
        svc.startOver(runId);
      }],
      ["a No at confirm, after another chore's timeout", async (runId) => {
        Object.assign(real, { maybeSent: true });
        closeHook = () => new Promise<void>(() => undefined); // the reset at confirm never settles: the generation moves on
        await svc.close(runId);
        await vi.advanceTimersByTimeAsync(1100);
        closeHook = null;
        expect(run(runId).state).toBe('confirm');
        svc.confirm(runId, false);
        svc.enqueue([job()]);
      }],
    ];

    it.each(ways)('%s: Chrome answers after the chore timed out: nothing more is cleared under the next run', async (_n, go) => {
      const runId = await start();
      const answer = holdAnswer();
      await go(runId);
      await vi.advanceTimersByTimeAsync(3000); // the close, then the stored clear it queued, time out
      expect(runners).toHaveLength(1);
      expect(clearedCookies).toEqual(['one']); // asked before the bound
      answer();
      await vi.advanceTimersByTimeAsync(100);
      expect(cleared).toEqual([]);
      expect(clearedCookies).toEqual(['one']);
      expect(cleanupOf(runId)).toEqual(['https://a.example']);
      expect(pages.open).toBe(0);
    });

    it.each(ways)('control, %s: Chrome answers slowly inside the bound: all is cleared before the next run', async (_n, go) => {
      const runId = await start();
      const answer = holdAnswer();
      await go(runId);
      await vi.advanceTimersByTimeAsync(500);
      expect(cleared).toEqual([]);
      expect(runners).toHaveLength(0);
      answer();
      await vi.advanceTimersByTimeAsync(100);
      expect(cleared).toEqual(['https://a.example']);
      expect(clearedCookies).toEqual(['one', 'two']);
      expect(runners).toHaveLength(1);
    });

    const holdLaunch = () => {
      let up!: () => void;
      ctxHold = new Promise<void>((r) => (up = r));
      return () => up();
    };
    /** Each chore that opens the browser, waiting on a launch (`late` answers it), with the session cookies carried for the next run and a run queued. */
    const launches: [string, number, () => Promise<{ carried: string[]; late: () => void }>][] = [
      ['the stored clear', 1500, async () => {
        await twoRuns('startOver'); // the close times out at 1000, then the clear starts
        jar = [cookie('sid')];
        Object.assign(svc, { carry: [...jar] });
        return { carried: ['sid'], late: holdLaunch() };
      }],
      ["a No at confirm's close", 500, async () => {
        const runId = await start();
        Object.assign(real, { maybeSent: true });
        await svc.close(runId);
        await vi.advanceTimersByTimeAsync(10); // the reset at confirm carries the session cookies
        const late = holdLaunch(); // before the No: its chore starts at once
        svc.confirm(runId, false);
        svc.enqueue([job()]);
        return { carried: ['one', 'two'], late };
      }],
    ];
    const ctxNow = () => (svc as unknown as { ctx?: unknown }).ctx;

    it.each(launches)('%s: a launch that answers after its chore timed out does not replace the context of the next run', async (_n, _at, go) => {
      const { carried, late } = await go();
      const before = runners.length;
      await vi.advanceTimersByTimeAsync(1500);
      ctxHold = null; // the next run's own launch is quick
      await vi.advanceTimersByTimeAsync(1000);
      expect(runners).toHaveLength(before + 1);
      const mine = ctxNow();
      expect(mine).toBeDefined();
      late();
      await vi.advanceTimersByTimeAsync(100);
      expect(ctxNow()).toBe(mine);
      expect(added).toEqual(carried);
      expect(cleared).toEqual([]);
    });

    it.each(launches)('%s: a launch that answers after its chore timed out, while the next run launches, leaves that run the carried cookies', async (_n, _at, go) => {
      const { carried, late } = await go();
      const before = runners.length;
      await vi.advanceTimersByTimeAsync(1500);
      const up = holdLaunch();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runners).toHaveLength(before + 1);
      late();
      await vi.advanceTimersByTimeAsync(100);
      expect(added).toEqual([]);
      up();
      await vi.advanceTimersByTimeAsync(100);
      expect(added).toEqual(carried);
      expect(cleared).toEqual([]);
    });

    it.each(launches)('control, %s: a slow launch inside the bound gets the carried cookies and clears; the next run gets them too', async (_n, at, go) => {
      const { carried, late } = await go();
      const before = runners.length;
      await vi.advanceTimersByTimeAsync(at);
      expect(added).toEqual([]);
      late();
      await vi.advanceTimersByTimeAsync(100);
      expect(cleared).toEqual(['https://a.example']);
      expect(runners).toHaveLength(before + 1);
      expect(added).toEqual([...carried, ...carried]);
    });

    it('a close that reaches its clear only after its chore timed out opens no page under the next run', async () => {
      const runId = await start();
      let closed!: () => void;
      (real as unknown as { pages: unknown[] }).pages.push({ close: () => new Promise<void>((r) => (closed = r)) });
      svc.startOver(runId);
      await vi.advanceTimersByTimeAsync(1500); // the close times out; the stored clear it queued clears, and run 2 starts
      expect(runners).toHaveLength(1);
      expect(pages.ever).toBe(1);
      closed();
      await vi.advanceTimersByTimeAsync(100);
      expect(pages.ever).toBe(1);
      expect(clearedCookies).toEqual([]);
    });
  });

  describe.each([
    ['a user Close', async (runId: number) => { await svc.stop(runId); void svc.close(runId); }],
    ['a crash close', async () => runners[0].fail(new Error('boom'))],
  ] as const)('%s in flight (real timers)', (_n, start) => {
    it.each(['startOver', 'turnOff'])('%s: run B starts only after A close resolves, and A is closed once', async (path) => {
      svc.onModuleDestroy();
      svc = build();
      const { runId } = svc.enqueue([job()]).queued[0];
      await flush();
      const a = runners[0];
      a.holdClose = true;
      await start(runId);
      await flush();
      expect(a.calls.filter((c) => c.startsWith('close'))).toHaveLength(1);
      let b: number;
      if (path === 'startOver') b = svc.startOver(runId);
      else {
        await expect(svc.setEnabled(false, [runId])).resolves.toMatchObject({ removed: 0 }); // returns while the close is held
        await svc.setEnabled(true);
        b = svc.enqueue([job()]).queued[0].runId;
      }
      await flush();
      expect(runners).toHaveLength(1);
      expect(run(b).state).toBe('queued');
      a.releaseClose();
      await until(() => runners.length === 2, 'B starts after the close resolved');
      expect(a.calls.filter((c) => c.startsWith('close'))).toHaveLength(1);
    });
  });

  describe.each([
    ['the timer close then a user Close', async (runId: number) => { await vi.advanceTimersByTimeAsync(400); void svc.close(runId); }],
    ['a double Start over', async (runId: number) => { await vi.advanceTimersByTimeAsync(400); expect(() => svc.startOver(runId)).toThrow(ConflictException); }],
  ] as const)('a maybe-sent run: %s', (_n, second) => {
    it('the row ends at confirm, never closed', async () => {
      svc.onModuleDestroy();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
      svc = build({ minuteMs: 300 });
      const { runId } = svc.enqueue([job()]).queued[0];
      await flush();
      const r = runners[0];
      host(1).record({ maybeSent: true });
      r.maybeSent = true;
      r.holdConfirm = true;
      await svc.stop(runId); // stopped; the keep-open timer closes it at 300 ms: the move to confirm is held
      await vi.advanceTimersByTimeAsync(400);
      expect(r.calls).toContain('close timed-out');
      await second(runId);
      r.releaseConfirm();
      await vi.advanceTimersByTimeAsync(50);
      expect(run(runId)).toMatchObject({ state: 'confirm' });
    });
  });

  it('on the real runner: a maybe-sent stopped run, the keep-open timer close then a user Close ends at confirm', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    const gate = { origins: () => [], passes: () => [], forget: () => undefined, dropBodies: () => undefined, reset: () => undefined } as unknown as Gate;
    let release!: () => void;
    let real!: ApplyRunner;
    svc = build({
      minuteMs: 300,
      runner: (ro) => {
        real = new ApplyRunner({ ...ro, gate });
        // No Chrome: run() opens one held page, whose close stands for a slow browser.
        (real as unknown as { run: () => Promise<void> }).run = () => {
          (real as unknown as { pages: unknown[] }).pages.push({ close: () => new Promise<void>((r) => (release = r)) });
          ro.host.setState('running');
          return new Promise<void>(() => undefined);
        };
        return real as unknown as Runner;
      },
    });
    const { runId } = svc.enqueue([job()]).queued[0];
    await flush();
    await svc.stop(runId);
    (real as unknown as { maybeSent: boolean }).maybeSent = true;
    (real as unknown as { o: RunnerOpts }).o.host.record({ maybeSent: true }); // the row says so too
    await vi.advanceTimersByTimeAsync(400); // the timer's close goes to confirm and holds on the page close
    void svc.close(runId).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    release();
    await vi.advanceTimersByTimeAsync(50);
    expect(run(runId)).toMatchObject({ state: 'confirm', reason: null });
  });
});

// Backlog 190 (design A2-A4): reopening a closed run's page, and the one start check Start over shares with it.
const JOB_URL = 'https://acme.example/jobs/reopen';
/** A job with one run that ran and closed, and the browser idle again. */
const closedRun = async (url?: string) => {
  const jobId = job(url);
  const { runId } = svc.enqueue([jobId]).queued[0];
  await flush();
  host(runners.length).closed('closed-by-you');
  await flush();
  return { jobId, runId };
};
const set = (runId: number, v: Partial<typeof applyRuns.$inferInsert>) => f.handle.db.update(applyRuns).set(v).where(eq(applyRuns.id, runId)).run();
const fields = (runId: number) => JSON.parse(run(runId).fieldsJson ?? '{}');
const rowCount = () => f.handle.db.select().from(applyRuns).all().length;
const BUSY = 'The browser is busy. Try again in a moment.';
/** Refused with this message, and nothing was started or written. */
const refused = (go: () => unknown, message: string) => {
  const before = [runners.length, rowCount()];
  expect(go).toThrow(new ConflictException(message));
  expect([runners.length, rowCount()]).toEqual(before);
};
const refusedReopen = async (runId: number, message: string) => {
  const before = [runners.length, rowCount()];
  await expect(svc.reopen(runId)).rejects.toThrow(new ConflictException(message));
  expect([runners.length, rowCount()]).toEqual(before);
};

describe('reopen a closed run', () => {
  it('a new run opens the last page at once, under the person\'s control, and names the run it reopens', async () => {
    const { jobId, runId } = await closedRun(JOB_URL);
    set(runId, { fieldsJson: JSON.stringify({ lastUrl: 'https://ats.example/form?t=1', landedUrl: 'https://ats.example/form' }) });
    svc.setPaused(true); // a paused queue does not hold the person's own act
    const logged = vi.spyOn(Logger.prototype, 'log');
    const id = await svc.reopen(runId);
    expect(logged).toHaveBeenCalledWith({ event: 'reopen', runId: id, reopenOf: runId });
    logged.mockRestore();
    await flush();
    expect(runners[1].calls).toEqual(['run reopen']);
    expect(runners[1].url).toBe('https://ats.example/form?t=1');
    expect(runners[1].formBefore).toBe(true);
    expect(run(id)).toMatchObject({ jobId, state: 'stopped', reason: 'by-you' });
    expect(run(id).startedAt).not.toBeNull();
    expect(svc.detail(id)).toMatchObject({ reopenOf: runId, control: 'user', pageUrl: 'https://ats.example/form?t=1' });
    expect(svc.detail(runId).reopenOf).toBeNull();
  });

  it('the detail says opening while the reopened page loads, and not after', async () => {
    const { runId } = await closedRun(JOB_URL);
    expect(svc.detail(runId).opening).toBe(false); // no runner
    const id = await svc.reopen(runId);
    const runner = runners[1]!;
    runner.holdOpen = true; // before `run` reaches its hold
    await flush();
    expect(svc.detail(id).opening).toBe(true);
    runner.loaded();
    await flush();
    expect(svc.detail(id).opening).toBe(false);
  });

  it.each(['a failed load', 'a Stop'])('opening is false once %s has stopped the run, though the runner has not said so yet', async (how) => {
    const { runId } = await closedRun(JOB_URL);
    const id = await svc.reopen(runId);
    const runner = runners[1]!;
    runner.holdOpen = true;
    await flush();
    expect(svc.detail(id).opening).toBe(true);
    if (how === 'a Stop') await svc.stop(id);
    else runner.o.host.setState('stopped', { reason: 'unreachable' });
    expect(runner.opening).toBe(true);
    expect(svc.detail(id)).toMatchObject({ state: 'stopped', opening: false });
  });

  it('a Take control whose page does not load is refused with its reason', async () => {
    const { runId } = await closedRun(JOB_URL);
    const id = await svc.reopen(runId);
    await flush();
    runners[1]!.takeOver = () => Promise.reject(new ConflictException('The page did not reload.'));
    await expect(svc.control(id, true)).rejects.toThrow('The page did not reload.');
  });

  it('I11: the reopened run keeps reopenOf, lastUrl and landedUrl through the records it makes', async () => {
    const { runId } = await closedRun();
    const urls = { lastUrl: 'https://ats.example/form?t=1', landedUrl: 'https://ats.example/form' };
    set(runId, { fieldsJson: JSON.stringify(urls) });
    const id = await svc.reopen(runId);
    await flush();
    for (const patch of [{ cleanup: ['https://ats.example'] }, { tookControl: 1 }, { maybeSent: true }]) {
      host(2).record(patch);
      expect(fields(id)).toMatchObject({ reopenOf: runId, ...urls, ...patch });
    }
  });

  it('a reopen can be reopened before it recorded anything of its own', async () => {
    const { runId } = await closedRun();
    set(runId, { fieldsJson: JSON.stringify({ lastUrl: 'https://ats.example/last' }) });
    const id = await svc.reopen(runId);
    expect(fields(id)).toEqual({ reopenOf: runId, lastUrl: 'https://ats.example/last' });
    expect(runners[1].formBefore).toBe(false); // no form page was recorded
    await flush();
    host(2).closed('timed-out');
    await flush();
    await svc.reopen(id);
    expect(runners[2].url).toBe('https://ats.example/last');
  });

  it('I8: a second press while the reopen opens, and once it is open, never makes two open runs', async () => {
    const { jobId, runId } = await closedRun();
    const id = await svc.reopen(runId);
    await refusedReopen(runId, BUSY);
    await flush();
    await refusedReopen(runId, BUSY);
    expect(runsOf(jobId).map((r) => r.id)).toEqual([runId, id]);
  });

  it('I3: an idle reopened page closes timed-out after the keep-open time', async () => {
    svc.onModuleDestroy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    f.handle.db.update(profile).set({ applyKeepOpenMin: 1 }).where(eq(profile.id, 1)).run();
    svc = build({ minuteMs: 300 });
    const { runId } = await closedRun();
    await vi.advanceTimersByTimeAsync(0);
    const id = await svc.reopen(runId);
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.detail(id).closeAt).not.toBeNull();
    await vi.advanceTimersByTimeAsync(299);
    expect(run(id).state).toBe('stopped');
    await vi.advanceTimersByTimeAsync(2);
    expect(run(id)).toMatchObject({ state: 'closed', reason: 'timed-out' });
  });

  it.each(['before it writes anything', 'before the run holds the slot', 'after it does'])('I2: a start that throws %s closes the row crash and frees the slot', async (when) => {
    const { runId } = await closedRun();
    const other = await closedRun();
    let boom = false;
    svc.onModuleDestroy();
    svc = build({ runner: (ro) => {
      if (boom && when === 'before the run holds the slot') throw new Error('boom');
      const r = new FakeRunner(ro, log, runners.length + 1);
      if (boom) r.run = () => { throw new Error('boom'); };
      runners.push(r);
      return r as unknown as Runner;
    } });
    await flush();
    boom = true;
    // The row must be born `starting`: a `queued` one left here would be run by tick as a full agent run.
    if (when === 'before it writes anything') vi.spyOn(f.svc, 'detail').mockImplementationOnce(() => { throw new Error('boom'); });
    await expect(svc.reopen(runId)).rejects.toThrow('boom');
    boom = false;
    const rows = f.handle.db.select().from(applyRuns).all();
    expect(rows.at(-1)).toMatchObject({ state: 'closed', reason: 'crash' });
    expect(rows.filter((r) => r.state !== 'closed')).toEqual([]);
    expect(run(other.runId).reason).toBe('closed-by-you'); // only its own row
    const { runId: next } = svc.enqueue([job()]).queued[0];
    await flush();
    expect(run(next).state).toBe('running');
  });
});

describe('reopen only while the browser is free (I1)', () => {
  it('a live run', async () => {
    const { runId } = await closedRun();
    svc.enqueue([job()]);
    await flush();
    await refusedReopen(runId, BUSY);
  });

  it('a sign-in, open or waiting', async () => {
    const { runId } = await closedRun();
    const release = await svc.loginGuard().acquire('gh', new AbortController().signal);
    await refusedReopen(runId, BUSY);
    release();
    await flush();
    const waiting = new AbortController();
    (svc as unknown as { chores: number }).chores = 1; // holds the next sign-in in line
    const p = svc.loginGuard().acquire('gh', waiting.signal).catch(() => undefined);
    (svc as unknown as { chores: number }).chores = 0;
    await refusedReopen(runId, BUSY);
    waiting.abort();
    await p;
    expect(svc.canStart(run(runId).jobId, run(runId))).toBeNull();
  });

  it('a cleanup still waiting for the slot', async () => {
    const { runId } = await closedRun();
    (svc as unknown as { deferred: unknown[] }).deferred.push(async () => undefined);
    await refusedReopen(runId, BUSY);
  });
});

describe('reopen waits for the chores a close leaves', () => {
  const inner = () => svc as unknown as { after(n: string, f: () => Promise<void>): void; chores: number; deferred: unknown[] };
  /** A chore that holds the chain until the returned function is called. */
  const hold = () => {
    let done!: () => void;
    const held = new Promise<void>((r) => (done = r));
    inner().after('reset', () => held);
    return done;
  };
  /** A reopen under way, and how it stands. */
  const press = (runId: number) => {
    const p: { state: string; done: Promise<number> } = { state: 'waiting', done: Promise.resolve(0) };
    p.done = svc.reopen(runId).then((id) => ((p.state = 'started'), id), (e: Error) => ((p.state = e.message), 0));
    return p;
  };

  it('a press during a chore waits, then starts one run', async () => {
    const { jobId, runId } = await closedRun();
    const done = hold();
    const p = press(runId);
    await flush();
    expect([p.state, runsOf(jobId).length, runners.length]).toEqual(['waiting', 1, 1]);
    done();
    const id = await p.done;
    expect(p.state).toBe('started');
    expect(runsOf(jobId).map((r) => [r.id, r.state])).toEqual([[runId, 'closed'], [id, 'starting']]);
  });

  it('a chore queued during the wait is waited for too', async () => {
    const { runId } = await closedRun();
    const first = hold();
    const p = press(runId);
    const second = hold();
    first();
    await flush();
    expect(p.state).toBe('waiting');
    second();
    await p.done;
    expect(p.state).toBe('started');
  });

  it('two presses during one chore make one run', async () => {
    const { jobId, runId } = await closedRun();
    const done = hold();
    const both = [press(runId), press(runId)];
    done();
    await Promise.all(both.map((p) => p.done));
    expect(both.map((p) => p.state)).toEqual(['started', BUSY]);
    expect(runsOf(jobId)).toHaveLength(2);
  });

  it('what turns up during the wait refuses: everything is checked again', async () => {
    const { jobId, runId } = await closedRun();
    const done = hold();
    const p = press(runId);
    f.handle.db.update(profile).set({ applyEnabled: false }).where(eq(profile.id, 1)).run();
    done();
    await p.done;
    expect(p.state).toBe('Apply for me is off. Turn it on in Settings, Labs.');
    expect(runsOf(jobId)).toHaveLength(1);
  });

  it.each<[string, () => void | Promise<unknown>]>([
    ['a live run', () => { svc.enqueue([job()]); (svc as unknown as { tick(): void }).tick(); }],
    ['a sign-in', () => { (svc as unknown as { login: boolean }).login = true; }],
    ['a sign-in in line', () => { (svc as unknown as { loginWaiters: unknown[] }).loginWaiters.push(() => undefined); }],
    ['a cleanup waiting for the slot', () => { inner().deferred.push(async () => undefined); }],
  ])('%s beside a chore refuses at once', async (_n, block) => {
    const { jobId, runId } = await closedRun();
    await block();
    await flush();
    const done = hold();
    const p = press(runId);
    await flush();
    expect(p.state).toBe(BUSY); // the chore is still held
    expect(runsOf(jobId)).toHaveLength(1);
    done();
  });

  it.each<[string, string, (jobId: number, runId: number) => void]>([
    ['Apply off', 'Apply for me is off. Turn it on in Settings, Labs.', () => void f.handle.db.update(profile).set({ applyEnabled: false }).where(eq(profile.id, 1)).run()],
    ['a job that left the Inbox', 'The job is no longer in the Inbox.', (jobId) => void f.handle.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, jobId)).run()],
    ['basics not confirmed', 'Confirm your application details first.', () => void f.handle.db.update(profile).set({ applyJson: '{}' }).where(eq(profile.id, 1)).run()],
    ['a run that cannot be opened again', "This run can't be opened again.", (_j, runId) => set(runId, { reason: 'copy-applied' })],
    ['a job with a queued run', 'This job already has a run.', (jobId) => void svc.enqueue([jobId])],
  ])('%s beside a chore alone is refused without waiting', async (_n, message, block) => {
    const { runId, jobId } = await closedRun();
    const other = await closedRun();
    const done = hold();
    block(jobId, runId);
    const p = press(runId);
    await flush();
    expect(p.state).toBe(message); // the chore is still held
    expect(inner().chores).toBe(1);
    expect(runsOf(other.jobId)).toHaveLength(1);
    done();
  });

  it('what changes during the wait is read again: the job leaves the Inbox, and no run is made', async () => {
    const { jobId, runId } = await closedRun();
    const done = hold();
    const p = press(runId);
    await flush();
    expect(p.state).toBe('waiting');
    f.handle.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, jobId)).run();
    done();
    await p.done;
    expect(p.state).toBe('The job is no longer in the Inbox.');
    expect(runsOf(jobId)).toHaveLength(1);
  });

  it('the run itself is read again after the wait', async () => {
    const { jobId, runId } = await closedRun();
    const done = hold();
    const p = press(runId);
    await flush();
    set(runId, { reason: 'copy-applied' });
    done();
    await p.done;
    expect(p.state).toBe("This run can't be opened again.");
    expect(runsOf(jobId)).toHaveLength(1);
  });

  it('a 37 s chore, the worst cleanup measured, is waited out', async () => {
    const { runId } = await closedRun();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = hold();
    const p = press(runId);
    await vi.advanceTimersByTimeAsync(37_000);
    expect(p.state).toBe('waiting');
    done();
    await vi.advanceTimersByTimeAsync(0);
    expect(p.state).toBe('started');
  });

  it('chores past the bound of one: busy, and no run', async () => {
    const { jobId, runId } = await closedRun();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = hold();
    const second = hold();
    const p = press(runId);
    await vi.advanceTimersByTimeAsync(37_000);
    first();
    await vi.advanceTimersByTimeAsync(22_999);
    expect(p.state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(p.state).toBe(BUSY);
    expect(runsOf(jobId)).toHaveLength(1);
    second();
  });

  it('a shutdown during the wait starts nothing', async () => {
    const { jobId, runId } = await closedRun();
    const done = hold();
    const p = press(runId);
    svc.onModuleDestroy();
    done();
    await p.done;
    expect(p.state).toBe(BUSY);
    expect(runsOf(jobId)).toHaveLength(1);
  });
});

/** An Inbox job pair: b reads as a copy of a. */
const copyPair = () => {
  const [a, b] = [job(), job()];
  for (const id of [a, b]) seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Staff Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null } });
  return [a, b];
};
/** A closed run of `jobId`, written directly: no queue, so a job enqueue would skip can have one. */
const closedRow = (jobId: number, v: Partial<typeof applyRuns.$inferInsert> = {}) =>
  f.handle.db.insert(applyRuns).values({ jobId, state: 'closed', reason: 'timed-out', createdAt: new Date(), endedAt: new Date(), ...v }).returning({ id: applyRuns.id }).get().id;

describe('one start check for reopen and Start over (I4)', () => {
  /** Both refuse `jobId` with this message and write nothing. */
  const bothRefuse = async (runId: number, message: string) => {
    await refusedReopen(runId, message);
    refused(() => svc.startOver(runId), message);
  };

  it('a job that left the Inbox', async () => {
    const { jobId, runId } = await closedRun();
    f.svc.setStatus(jobId, 'done', 'user', { outcome: 'Abandoned' });
    expect(svc.enqueue([jobId]).skipped).toEqual([{ id: jobId, why: 'not-in-inbox' }]);
    await bothRefuse(runId, 'The job is no longer in the Inbox.');
  });

  it('a job the agent applied to, from an earlier closed row, after an Undo', async () => {
    const { jobId, runId } = await closedRun();
    svc.enqueue([jobId]);
    await flush();
    host(2).record({ host: 'acme.example' });
    host(2).submitted(Buffer.from('jpeg'), 'Thank you');
    await flush();
    f.svc.setStatus(jobId, 'ingested', 'user'); // I applied's Undo
    expect(svc.enqueue([jobId]).skipped).toEqual([{ id: jobId, why: 'already-submitted' }]);
    await bothRefuse(runId, 'You already applied to this job.');
    expect(svc.detail(runId)).toMatchObject({ state: 'closed', jobBack: true, startBlock: 'You already applied to this job.' });
  });

  it('a copy of an applied job, in the Inbox or stopped out of it', async () => {
    const [a, b] = copyPair();
    const runId = closedRow(b);
    f.svc.setStatus(a, 'applied', 'user');
    vi.spyOn(f.svc, 'applyBlock').mockReturnValue(null); // copyBlock alone
    expect(svc.enqueue([b]).skipped).toEqual([{ id: b, why: 'copy-applied' }]);
    await bothRefuse(runId, 'You already applied to a copy of this job.');
    expect(svc.detail(runId)).toMatchObject({ jobBack: true, startBlock: 'You already applied to a copy of this job.' });
    set(runId, { state: 'stopped' }); // a stopped run offers Start over too
    expect(svc.detail(runId).startBlock).toBe('You already applied to a copy of this job.');
    set(runId, { state: 'waiting' }); // nothing to start again
    expect(svc.detail(runId).startBlock).toBeNull();
    set(runId, { state: 'closed' });
    f.handle.db.update(jobs).set({ status: 'initialized', duplicateOf: a }).where(eq(jobs.id, b)).run();
    await bothRefuse(runId, 'You already applied to a copy of this job.');
  });

  it('a copy of a job still at "Did it go through?" says it may have been sent', async () => {
    const [a, b] = copyPair();
    const runId = closedRow(b);
    const confirm = closedRow(a, { state: 'confirm', reason: null });
    await bothRefuse(runId, 'A copy may have been sent. Answer that one first.');
    expect(svc.detail(runId).startBlock).toBe('A copy may have been sent. Answer that one first.');
    set(confirm, { state: 'submitted' });
    await bothRefuse(runId, 'You already applied to a copy of this job.');
  });

  it('a closed run whose job has a newer run at "Did it go through?" offers no start', async () => {
    const { runId } = await closedRun();
    const next = svc.startOver(runId);
    await flush();
    host(2).setState('stopped', { reason: 'by-you' });
    expect(svc.detail(next).startBlock).toBeNull(); // its own open run is no bar to it
    host(2).setState('confirm');
    expect(run(next).state).toBe('confirm');
    expect(svc.detail(runId).startBlock).toBe('This job already has a run.');
    await refusedReopen(runId, 'This job already has a run.');
    refused(() => svc.startOver(runId), 'That run may have sent the application.');
    f.handle.db.update(profile).set({ applyJson: '{}' }).where(eq(profile.id, 1)).run();
    expect(svc.detail(runId).startBlock).toBe('This job already has a run.'); // unconfirmed details hide nothing
  });

  it('details not confirmed', async () => {
    const { jobId, runId } = await closedRun();
    f.handle.db.update(profile).set({ applyJson: '{}' }).where(eq(profile.id, 1)).run();
    expect(() => svc.enqueue([jobId])).toThrow('Confirm your application details first.');
    await bothRefuse(runId, 'Confirm your application details first.');
    expect(svc.detail(runId).startBlock).toBeNull(); // fixable: the buttons stay, and the press says why
    vi.spyOn(f.svc, 'applyBlock').mockReturnValue({ other: jobId + 100, pending: false });
    expect(svc.detail(runId).startBlock).toBe('You already applied to a copy of this job.'); // it hides no other refusal
  });

  it('a definite applied block', async () => {
    const { jobId, runId } = await closedRun();
    vi.spyOn(f.svc, 'applyBlock').mockReturnValue({ other: jobId + 100, pending: false });
    await bothRefuse(runId, 'You already applied to a copy of this job.');
  });

  it('a pending applied block refuses a reopen; Start over queues and tick holds it', async () => {
    const { jobId, runId } = await closedRun();
    vi.spyOn(f.svc, 'applyBlock').mockReturnValue({ other: jobId + 100, pending: true });
    await refusedReopen(runId, 'A copy may have been sent. Answer that one first.');
    expect(svc.detail(runId).startBlock).toBeNull(); // Start over is taken, so its button stays
    const id = svc.startOver(runId);
    await flush();
    expect(run(id).state).toBe('queued');
  });

  it('reopen only: the posting another job is at "Did it go through?" for, or said Yes to (waitOn)', async () => {
    const [a, b] = [job(), job()];
    const runId = closedRow(b, { reason: 'removed', fieldsJson: JSON.stringify({ waitOn: a }) });
    const confirm = closedRow(a, { state: 'confirm', reason: null });
    await refusedReopen(runId, 'A copy may have been sent. Answer that one first.');
    set(confirm, { state: 'submitted' });
    await refusedReopen(runId, 'You already applied to a copy of this job.');
  });

  it('reopen only: Apply for me off', async () => {
    const { runId } = await closedRun();
    f.handle.db.update(profile).set({ applyEnabled: false }).where(eq(profile.id, 1)).run();
    await refusedReopen(runId, 'Apply for me is off. Turn it on in Settings, Labs.');
  });

  it('reopen only: a job with an open run', async () => {
    const { jobId, runId } = await closedRun();
    svc.setPaused(true);
    svc.enqueue([jobId]);
    await refusedReopen(runId, 'This job already has a run.');
  });

  it.each(['copy-pending', 'copy-applied', 'applied-before', null, 'a-reason-added-later'])('reopen only: a closed run with reason %s', async (reason) => {
    const { runId } = await closedRun();
    set(runId, { reason });
    await refusedReopen(runId, "This run can't be opened again.");
  });

  it.each(['timed-out', 'closed-by-you', 'crash', 'restart', 'browser', 'not-sent', 'removed', 'job-moved', 'by-you', 'no-apply', 'unreachable', 'needs-file'])('a closed run with reason %s reopens', async (reason) => {
    const { runId } = await closedRun();
    set(runId, { reason });
    expect(await svc.reopen(runId)).toBeGreaterThan(runId);
  });

  it('reopen only: a run row that is not closed', async () => {
    const jobId = job();
    const runId = closedRow(jobId, { state: 'submitted' }); // its reason is a reopenable one
    vi.spyOn(f.svc, 'summariesOf').mockReturnValue([{ status: 'ingested', archived: false } as never]); // past the applied check: the row's state alone
    await refusedReopen(runId, "This run can't be opened again.");
  });

  it('Start over on an open run that may have sent still asks first, whatever else refuses', async () => {
    const jobId = job();
    const { runId } = svc.enqueue([jobId]).queued[0];
    await flush();
    host(1).setState('stopped', { reason: 'by-you' });
    host(1).record({ maybeSent: true });
    runners[0].maybeSent = true;
    f.svc.setStatus(jobId, 'ingested', 'user');
    vi.spyOn(f.svc, 'applyBlock').mockReturnValue({ other: jobId + 100, pending: false });
    refused(() => svc.startOver(runId), 'This one may have been sent. Answer Did it go through? first.');
    await flush();
    expect(run(runId).state).toBe('confirm');
  });

  it('a refused Start over leaves the open run open', async () => {
    const jobId = job();
    const { runId } = svc.enqueue([jobId]).queued[0];
    await flush();
    host(1).setState('stopped', { reason: 'by-you' });
    vi.spyOn(f.svc, 'applyBlock').mockReturnValue({ other: jobId + 100, pending: false });
    refused(() => svc.startOver(runId), 'You already applied to a copy of this job.');
    expect(run(runId).state).toBe('stopped');
  });
});

describe('the page URL (I9)', () => {
  const refusedUrl = 'http://127.0.0.1:3430/api';

  it('the first of lastUrl, landedUrl and the post that may be opened; none is 409', async () => {
    const { jobId, runId } = await closedRun(JOB_URL);
    const urls = (lastUrl?: string, landedUrl?: string) => set(runId, { fieldsJson: JSON.stringify({ lastUrl, landedUrl }) });
    urls(refusedUrl, 'https://ats.example/landed');
    expect(svc.detail(runId).pageUrl).toBe('https://ats.example/landed');
    urls(refusedUrl, 'chrome-error://chromewebdata/');
    expect(svc.detail(runId).pageUrl).toBe(JOB_URL);
    f.handle.db.update(jobs).set({ url: refusedUrl }).where(eq(jobs.id, jobId)).run();
    expect(svc.detail(runId).pageUrl).toBeNull();
    await refusedReopen(runId, "That page can't be opened here.");
    urls(refusedUrl, 'https://ats.example/landed');
    await svc.reopen(runId);
    expect(runners[1].url).toBe('https://ats.example/landed');
  });

  it('a live run shows the page it is on', async () => {
    const { runId } = svc.enqueue([job(JOB_URL)]).queued[0];
    await flush();
    expect(svc.detail(runId).pageUrl).toBe(JOB_URL);
    runners[0].liveUrl = 'https://ats.example/now';
    expect(svc.detail(runId).pageUrl).toBe('https://ats.example/now');
  });
});
