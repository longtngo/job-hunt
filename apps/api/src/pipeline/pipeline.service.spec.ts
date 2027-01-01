import { ErrorKind as ErrorKindEnum, type ErrorKind, type RunKind } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import { DbModule } from '../db/db.module';
import { putCareer } from '../career/state';
import { applyRuns, jobs, profile, ratingEvents, resumes, rounds, runs, statusEvents } from '../db/schema';
import { DB } from '../db/tokens';
import { JobsModule } from '../jobs/jobs.module';
import { companyRecord, JobsService, stoppedByFlag, type RunRow } from '../jobs/jobs.service';
import { defaultClassify } from '../jobs/test-helpers';
import {
  PIPELINE_HANDLERS, PipelineService, Superseded,
  type Classify, type Handler,
} from './pipeline.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import { PREREQ } from './prereq';
import { LinkedinBrowser } from '../reader/linkedin-browser';
import { ReaderError } from '../reader/page-reader';
import { putList } from '../skills/state';
import { AiTimeout } from '../ai/tasks';
import { APPLY_OPEN_STATES, copy } from '@jh/shared';
import { vi } from 'vitest';

// ---- fakes ---------------------------------------------------------------------------------------
const OUT: Record<RunKind, unknown> = {
  screen: { obviousMisfit: false, reason: '' },
  read: { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] },
  research: { facts: [] },
  score: { score: 7, rationale: 'fit', strengths: [], gaps: [], dealbreakersHit: [] },
  round: { people: [] },
  match: { copyOf: null, checked: [], failed: false },
  posts: { posts: [], candidates: [], failedJudges: 0, costUsd: null },
};
const err = (kind: string, message = kind, extra: object = {}) => Object.assign(new Error(message), { kind }, extra);

type Behaviour = 'ok' | 'hold' | Error;
/** A job's title as last read, spacing and punctuation aside: two jobs with one title are the exact role (the company is one here). */
const titleOf = (jobId: number) => {
  const read = handle.db.select().from(runs).where(and(eq(runs.jobId, jobId), eq(runs.kind, 'read'), eq(runs.state, 'done'))).all().at(-1);
  return read && (JSON.parse(read.outputJson!) as { positionTitle: string }).positionTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
};
/** An arm's verdict ({copyOf: the job judged the same, checked, failed}) as the judge's pass: one look per job asked. As the real
 * pass, a flagged original with the job's own title is always listed, as the exact role. */
const pass = (o: unknown, jobId: number) => {
  const { copyOf, checked, failed, confidence, reason } = o as { copyOf: number | null; checked: number[]; failed: boolean; confidence?: number; reason?: string };
  const exact = (id: number) => titleOf(id) === titleOf(jobId);
  const looks = [...new Set([...(copyOf === null ? [] : [copyOf]), ...checked])]
    .map((id) => ({ id, exact: exact(id), via: 'ai', verdict: id === copyOf ? 'same' : failed ? null : 'different', ...(id === copyOf && { confidence, reason }) }));
  const flag = handle.db.select().from(jobs).where(eq(jobs.id, jobId)).get()?.duplicateOf;
  if (flag != null && exact(flag) && !looks.some((l) => l.id === flag)) looks.unshift({ id: flag, exact: true, via: 'title', verdict: null, confidence: undefined, reason: undefined });
  // A failed call leaves its look with no verdict, and a look with none is not `checked`.
  return { looks, checked: checked.filter((id) => looks.find((l) => l.id === id)!.verdict !== null) };
};
interface Call { run: RunRow; signal: AbortSignal; profile?: unknown; resolve(): void; reject(e: unknown): void; settled: boolean }
/** Each job's post is its own role unless a test says otherwise (a shared one would be flagged as the same role). */
const postOf = (run: RunRow) => ({ ...(OUT.read as object), positionTitle: `Eng ${run.jobId}` });
function fakes(plan: (run: RunRow, nth: number) => Behaviour = () => 'ok', out: Partial<Record<RunKind, unknown>> = {}, read: (run: RunRow) => unknown = postOf, match?: (run: RunRow) => unknown) {
  const calls: Call[] = [];
  const s = { calls, inFlight: 0, max: 0 };
  const handler: Handler = (run, ctx) => {
    const nth = calls.filter((c) => c.run.id === run.id).length + 1;
    s.inFlight++;
    s.max = Math.max(s.max, s.inFlight);
    return new Promise((res, rej) => {
      const c: Call = {
        run, signal: ctx.signal, profile: ctx.profile, settled: false,
        resolve: () => { c.settled = true; s.inFlight--; res({ output: run.kind === 'read' && !('read' in out) ? read(run) : { ...OUT, ...out }[run.kind as RunKind], model: 'fake' }); },
        reject: (e) => { c.settled = true; s.inFlight--; rej(e); },
      };
      calls.push(c);
      const b = plan(run, nth);
      if (b === 'ok') c.resolve();
      else if (b instanceof Error) c.reject(b);
    });
  };
  const matchHandler: Handler = (run) => Promise.resolve(match?.(run) ?? OUT.match).then((output) => ({ output: pass(output, run.jobId) }));
  const handlers = { read: handler, match: matchHandler, screen: handler, research: handler, score: handler, round: handler, posts: handler };
  return Object.assign(s, {
    handlers,
    of: (jobId: number, kind: RunKind) => calls.filter((c) => c.run.jobId === jobId && c.run.kind === kind),
    held: () => calls.filter((c) => !c.settled),
  });
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

// ---- fixture -------------------------------------------------------------------------------------
let home: string;
let handle: DbHandle;
let started: PipelineService[] = [];
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-pipe-'));
  handle = await openDb(home);
});
afterEach(() => {
  for (const p of started) p.stop();
  started = [];
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

/** A lane booted long ago: its gap has elapsed, so only pause and holds gate it. */
const openLane = () => new LinkedinLane(() => 0);
function system(f: ReturnType<typeof fakes>, opts: { classify?: Classify; gate?: LinkedinLane } = {}) {
  const pipe = new PipelineService(handle, f.handlers, opts.classify ?? defaultClassify, opts.gate ?? openLane());
  const svc = new JobsService(handle, pipe, () => Date.now());
  svc.onModuleInit();
  return { pipe, svc, start: () => (started.push(pipe), pipe.start()) };
}

const db = () => handle.db;
/** A job's runs; the posts search every research queues beside the chain is left out unless asked for (known-post.spec covers it). */
const runsOf = (jobId: number, kind?: RunKind) =>
  db().select().from(runs).where(eq(runs.jobId, jobId)).all().filter((r) => (kind ? r.kind === kind : r.kind !== 'posts'));
const statusOf = (jobId: number) => db().select().from(jobs).where(eq(jobs.id, jobId)).get()?.status;
let seq = 0;
const mkJobs = (svc: JobsService, n: number) =>
  svc.create(Array.from({ length: n }, () => `https://a${++seq}.com/job/${seq}`), false).created.map((c) => c.id);

// ---- tests ---------------------------------------------------------------------------------------
describe('I4 prerequisites', () => {
  it('research fails twice -> job stays initialized, no score run; other jobs are ingested', async () => {
    let A = 0;
    const f = fakes((r) => (r.jobId === A && r.kind === 'research' ? err('unknown', 'boom') : 'ok'));
    const s = system(f);
    const ids = mkJobs(s.svc, 3);
    A = ids[1];
    s.start();
    await flush();
    expect(f.of(A, 'research')).toHaveLength(2);
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'failed', attempts: 2, errorKind: 'unknown' }]);
    expect(runsOf(A, 'score')).toEqual([]);
    expect(statusOf(A)).toBe('initialized');
    for (const id of [ids[0], ids[2]]) expect(statusOf(id)).toBe('ingested');
  });

  it('enqueue(score) after failed research -> score failed blocked naming research; others unaffected', async () => {
    let A = 0;
    const f = fakes((r) => (r.jobId === A && r.kind === 'research' ? err('unknown') : 'ok'));
    const s = system(f);
    const ids = mkJobs(s.svc, 2);
    A = ids[0];
    s.start();
    await flush();
    s.svc.run(A, 'score');
    await flush();
    const [score] = runsOf(A, 'score');
    expect(score).toMatchObject({ state: 'failed', errorKind: 'blocked', attempts: 0 });
    expect(score.error?.split('\n')[0]).toBe('Research failed earlier; re-run it first.');
    expect(f.of(A, 'score')).toHaveLength(0);
    expect(statusOf(ids[1])).toBe('ingested');
  });

  it('a failed read blocks a queued research (prerequisite list includes read)', async () => {
    let A = 0;
    const f = fakes((r) => (r.jobId === A && r.kind === 'read' ? err('needs_login') : 'ok'));
    const s = system(f);
    const ids = mkJobs(s.svc, 2);
    A = ids[0];
    s.start();
    await flush();
    s.svc.run(A, 'research');
    await flush();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'failed', errorKind: 'blocked' }]);
    expect(runsOf(A, 'research')[0].error?.split('\n')[0]).toBe('Read failed earlier; re-run it first.');
    expect(f.of(A, 'research')).toHaveLength(0);
  });

  // Generic rule: a queued run waits for a prerequisite that is done, queued or running, or while another pipeline run of its job is
  // live (it may still lead there). One that never ran, or that archive cut, with nothing live fails it as blocked at once, so no job
  // sits "Waiting to ..." with nothing running.
  it('a score whose research archive cut, with nothing live, fails blocked at once naming research; other jobs unaffected', async () => {
    let A = 0;
    const f = fakes((r) => (r.jobId === A && r.kind === 'research' ? 'hold' : 'ok'));
    const s = system(f);
    const ids = mkJobs(s.svc, 2);
    A = ids[0];
    s.start();
    await flush();
    s.svc.patch(A, { archived: true }); // supersedes the held research; its newest run stays superseded (a never-run one: the copy test)
    await flush();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'superseded' }]);
    s.pipe.enqueue(A, 'score'); // the queue's own: a user's request on an archived job is refused
    await flush();
    const [score] = runsOf(A, 'score');
    expect(score).toMatchObject({ state: 'failed', errorKind: 'blocked', attempts: 0 });
    expect(score.error?.split('\n')[0]).toBe('Research has not run yet; run it first.');
    expect(f.of(A, 'score')).toHaveLength(0);
    expect(s.svc.list().jobs.find((j) => j.id === A)?.progress).toBeUndefined();
    expect(statusOf(ids[1])).toBe('ingested');
  });

  // Two jobs: one job's re-read or re-research must not supersede the other's posts run.
  it('a posts run waits for read and research, and a re-read or re-research of its job supersedes it', () => {
    const s = system(fakes()); // never started: every run stays queued
    const [A, B] = mkJobs(s.svc, 2);
    expect(PREREQ.posts).toEqual(['read', 'research']);
    for (const kind of ['read', 'research'] as const) {
      const a = s.pipe.enqueue(A, 'posts');
      const b = s.pipe.enqueue(B, 'posts');
      s.pipe.enqueue(A, kind);
      expect(runsOf(A, 'posts').find((r) => r.id === a)?.state).toBe('superseded');
      expect(runsOf(B, 'posts').find((r) => r.id === b)?.state).toBe('queued');
    }
  });

  it('a batch of enqueues in one turn is claimed by ONE tick, not one per enqueue', async () => {
    // Each tick reads every queued run, so a tick per enqueue made a batch of n links cost n x n reads: 21.8 s of ticks
    // for 3,000 links (~/reports/job-hunt/2026-12/2026-12-18/a1-jobs-url-cap/baseline.txt).
    const f = fakes(() => 'hold');
    const s = system(f);
    s.start();
    await flush();
    const tick = vi.spyOn(s.pipe, 'tick');
    mkJobs(s.svc, 5);
    await flush();
    expect(tick).toHaveBeenCalledTimes(1);
    expect(f.held().length).toBeGreaterThan(0); // the one tick still claimed the batch
  });

  it('a queued posts search reads no prerequisites while one posts run is in flight, and is claimed when that one ends (backlog 214)', async () => {
    // A tick reads every queued run's prerequisites before the one-posts-in-flight skip; with 300 queued posts runs that is ~39 ms a
    // tick. The skip belongs before the reads. Accepted effect: a waiting posts run whose prerequisite failed is marked blocked only
    // once the in-flight one has ended.
    const f = fakes((r) => (r.kind === 'posts' ? 'hold' : 'ok'));
    const s = system(f);
    s.start();
    const ids = mkJobs(s.svc, 3);
    await flush(); // every chain done: each research queued its posts search, prerequisites done
    const held = f.held().filter((c) => c.run.kind === 'posts');
    expect(held).toHaveLength(1); // claim raises postsInFlight, so the other two wait
    expect(held[0].run.jobId).toBe(ids[0]);
    for (const id of ids.slice(1)) expect(runsOf(id, 'posts')).toMatchObject([{ state: 'queued' }]);
    const spy = vi.spyOn(s.pipe as unknown as { prereqState: (jobId: number, kind: RunKind) => string | undefined }, 'prereqState');
    s.pipe.tick();
    expect(spy.mock.calls.filter(([jobId]) => ids.slice(1).includes(jobId))).toHaveLength(0); // no reads for the waiting searches
    spy.mockRestore();
    held[0].resolve();
    await flush();
    expect(runsOf(ids[1], 'posts')).toMatchObject([{ state: 'running' }]); // the next one is claimed when the held one ends
  });

  it('a score asked for while the quick check runs waits (research has no run yet, but the check leads to it)', async () => {
    let hold = true;
    const f = fakes((r) => (hold && r.kind === 'screen' ? 'hold' : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.pipe.enqueue(A, 'score'); // the queue's rule; a request would find the chain live (JobsService.run)
    await flush();
    expect(runsOf(A, 'score')).toMatchObject([{ state: 'queued' }]);
    hold = false;
    f.held().forEach((c) => c.resolve());
    await flush();
    expect(runsOf(A).map((r) => `${r.kind}:${r.state}`)).toEqual(['read:done', 'match:done', 'screen:done', 'score:superseded', 'research:done', 'score:done']);
    expect(runsOf(A).filter((r) => r.errorKind === 'blocked')).toEqual([]);
  });

  // Score it then Re-score on a hand job: the second request finds the first one's chain live and adds nothing, so the held score call
  // is neither aborted nor made twice. Two jobs: the other job's live chain does not swallow its own request.
  it('a second score request while the first one\'s chain runs queues nothing and makes one score call (2-job fixture)', async () => {
    const f = fakes((r) => (r.kind === 'score' ? 'hold' : 'ok'));
    const s = system(f);
    const hand = (title: string) => {
      const r = s.svc.createManual({ company: 'Linear', title, location: '', salary: '' });
      return 'created' in r ? r.created.id : expect.unreachable('no job was created');
    };
    const [A, B] = [hand('Eng A'), hand('Eng B')];
    s.start();
    s.svc.run(A, 'score'); // Score it: the chain from its screen
    s.svc.run(A, 'score'); // pressed again before anything ran
    await flush();
    expect(f.of(A, 'score')).toHaveLength(1); // held, running
    s.svc.run(A, 'score'); // Re-score while the score call is out
    s.svc.run(B, 'score');
    await flush();
    expect(runsOf(A).map((r) => `${r.kind}:${r.state}`)).toEqual(['read:done', 'screen:done', 'research:done', 'score:running']); // a hand job's read is its typing: never judged
    expect(f.of(A, 'score').map((c) => c.signal.aborted)).toEqual([false]);
    expect(runsOf(B).map((r) => r.kind)).toEqual(['read', 'screen', 'research', 'score']);
    f.held().forEach((c) => c.resolve());
    await flush();
    expect(f.of(A, 'score')).toHaveLength(1);
    expect(runsOf(A, 'score').map((r) => r.state)).toEqual(['done']);
    // Once the chain is done, a request scores again.
    s.svc.run(A, 'score');
    await flush();
    expect(f.of(A, 'score')).toHaveLength(2);
  });

  // Two arms on one held score call: a plain second request adds nothing; Don't adjust changed what it scores with, so it replaces it.
  it.each([
    ['a plain Re-score', (s: ReturnType<typeof system>, id: number) => s.svc.run(id, 'score'), ['score:running'], [false]],
    ["Don't adjust this job", (s: ReturnType<typeof system>, id: number) => s.svc.setAdjust(id, false), ['score:superseded', 'score:running'], [true, false]],
  ] as const)('%s while a score call is out', async (_n, act, scores, aborted) => {
    const f = fakes((r) => (r.kind === 'score' ? 'hold' : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(f.of(A, 'score')).toHaveLength(1);
    act(s, A);
    await flush();
    expect(runsOf(A, 'score').map((r) => `score:${r.state}`)).toEqual(scores);
    expect(f.of(A, 'score').map((c) => c.signal.aborted)).toEqual(aborted);
  });

  it('score waits (not blocked) while research is still queued', async () => {
    const f = fakes((r) => (r.kind === 'research' ? 'hold' : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.pipe.enqueue(A, 'score'); // research is running (held): score must wait, not run and not fail (a request would find the chain live)
    await flush();
    expect(runsOf(A, 'score')).toMatchObject([{ state: 'queued' }]);
    expect(f.of(A, 'score')).toHaveLength(0);
  });

  it('re-run read that fails needs_login while research queued -> research superseded, nothing left queued', async () => {
    let failRead = false;
    const f = fakes((r) => (r.kind === 'research' ? 'hold' : r.kind === 'read' && failRead ? err('needs_login') : 'ok'));
    const s = system(f);
    const [A, B, C] = mkJobs(s.svc, 3);
    s.start();
    await flush();
    // B and C... whichever two researches got slots are held; A's research must be queued behind them.
    const held = f.held();
    expect(held).toHaveLength(2);
    const waiting = [A, B, C].find((id) => !held.some((c) => c.run.jobId === id)) as number;
    expect(runsOf(waiting, 'research')).toMatchObject([{ state: 'queued' }]);
    failRead = true;
    s.svc.run(waiting, 'read');
    for (const c of held) c.resolve();
    await flush();
    expect(runsOf(waiting, 'research')).toMatchObject([{ state: 'superseded' }]);
    expect(runsOf(waiting, 'read').at(-1)).toMatchObject({ state: 'failed', errorKind: 'needs_login', attempts: 1 });
    expect(runsOf(waiting).filter((r) => r.state === 'queued' || r.state === 'running')).toEqual([]);
    expect(f.of(waiting, 'research')).toHaveLength(0);
    for (const id of [A, B, C].filter((x) => x !== waiting)) expect(statusOf(id)).toBe('ingested');
  });
});

describe('I6 attempts', () => {
  it('always-unknown -> exactly 2 handler calls then failed; the other job is unaffected', async () => {
    let A = 0;
    const f = fakes((r) => (r.jobId === A && r.kind === 'read' ? err('unknown', 'nope') : 'ok'));
    const s = system(f);
    const ids = mkJobs(s.svc, 2);
    A = ids[0];
    s.start();
    await flush();
    expect(f.of(A, 'read')).toHaveLength(2);
    expect(runsOf(A, 'read')).toMatchObject([{ state: 'failed', attempts: 2, errorKind: 'unknown' }]);
    expect(runsOf(A, 'read')[0].error?.split('\n')[0]).toBe('nope');
    expect(statusOf(ids[1])).toBe('ingested');
  });

  it('restart during attempt 2 -> failed interrupted, no 3rd call; an attempt-1 run resumes', async () => {
    let A = 0;
    const f1 = fakes((r, nth) => (r.jobId === A && r.kind === 'read' ? (nth === 1 ? err('unknown') : 'hold') : r.kind === 'research' ? 'hold' : 'ok'));
    const s1 = system(f1);
    const ids = mkJobs(s1.svc, 2);
    A = ids[1];
    s1.start();
    await flush();
    expect(runsOf(A, 'read')).toMatchObject([{ state: 'running', attempts: 2 }]);
    expect(runsOf(ids[0], 'research')).toMatchObject([{ state: 'running', attempts: 1 }]);
    s1.pipe.stop();
    await flush();
    // stop() must leave rows for the boot rule, not mark them itself
    expect(runsOf(A, 'read')).toMatchObject([{ state: 'running', attempts: 2 }]);
    expect(runsOf(ids[0], 'research')).toMatchObject([{ state: 'running', attempts: 1 }]);

    const f2 = fakes();
    const s2 = system(f2);
    s2.start();
    await flush();
    expect(runsOf(A, 'read')).toMatchObject([{ state: 'failed', errorKind: 'interrupted', attempts: 2 }]);
    expect(runsOf(A, 'read')[0].error).toBe('Interrupted by restart.');
    expect(f2.of(A, 'read')).toHaveLength(0);
    expect(runsOf(ids[0], 'research')).toMatchObject([{ state: 'done', attempts: 2 }]);
    expect(statusOf(ids[0])).toBe('ingested');
  });
});

describe('I7 boot', () => {
  it('seeded running attempts=1 -> done after start(); attempts=2 -> failed interrupted', async () => {
    const f = fakes();
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    db().update(runs).set({ state: 'running', attempts: 1 }).where(eq(runs.jobId, A)).run();
    db().update(runs).set({ state: 'running', attempts: 2 }).where(eq(runs.jobId, B)).run();
    s.start();
    await flush();
    expect(runsOf(A, 'read')).toMatchObject([{ state: 'done', attempts: 2 }]);
    expect(statusOf(A)).toBe('ingested');
    expect(runsOf(B, 'read')).toMatchObject([{ state: 'failed', errorKind: 'interrupted' }]);
    expect(f.of(B, 'read')).toHaveLength(0);
  });

  it('nothing is claimed before start()', async () => {
    const f = fakes();
    const s = system(f);
    mkJobs(s.svc, 2);
    await flush();
    expect(f.calls).toHaveLength(0);
  });

  it('the interval tick claims work that no enqueue kicked', async () => {
    const f = fakes();
    const s = system(f);
    s.start();
    const [A] = mkJobs(s.svc, 1);
    await flush();
    db().update(runs).set({ state: 'queued', attempts: 0 }).where(eq(runs.jobId, A)).run(); // queued behind the pipeline's back
    db().delete(runs).where(eq(runs.kind, 'research')).run();
    db().delete(runs).where(eq(runs.kind, 'score')).run();
    const before = f.calls.length;
    await new Promise((r) => setTimeout(r, 400));
    await flush();
    expect(f.calls.length).toBeGreaterThan(before);
  });

  it('stop() aborts in-flight calls and ignores their settle', async () => {
    const f = fakes((r) => (r.kind === 'read' ? 'hold' : 'ok'));
    const s = system(f);
    mkJobs(s.svc, 2);
    s.start();
    await flush();
    const held = f.held();
    expect(held.length).toBeGreaterThan(0);
    s.pipe.stop();
    expect(held.every((c) => c.signal.aborted)).toBe(true);
    for (const c of held) c.resolve();
    await flush();
    expect(db().select().from(runs).where(eq(runs.state, 'done')).all()).toEqual([]);
  });
});

describe('I13 AI slots', () => {
  it('5 jobs held open -> max 2 concurrent AI calls; superseded call is aborted; slot freed only when it settles', async () => {
    const f = fakes((r) => (r.kind === 'research' ? 'hold' : 'ok'));
    const s = system(f);
    const ids = mkJobs(s.svc, 5);
    s.start();
    await flush();
    expect(f.max).toBe(2);
    expect(s.pipe.state().inFlightAi).toBe(2);
    const [h1, h2] = f.held();
    s.svc.run(h1.run.jobId, 'research'); // supersede a held call
    await flush();
    expect(h1.signal.aborted).toBe(true);
    expect(h1.signal.reason).toBeInstanceOf(Superseded);
    expect(h2.signal.aborted).toBe(false);
    // the fake ignores abort: the call has not settled, so its slot is still held
    expect(s.pipe.state().inFlightAi).toBe(2);
    expect(f.held()).toHaveLength(2);
    h1.reject(h1.signal.reason);
    await flush();
    expect(f.held()).toHaveLength(2);
    expect(f.max).toBe(2);
    while (f.held().length) {
      for (const c of f.held()) c.resolve();
      await flush();
      expect(f.max).toBe(2);
    }
    for (const id of ids) expect(statusOf(id)).toBe('ingested');
  });
});

describe('I14 supersede', () => {
  it('research#1 held, re-run, release #1 then #2 -> only #2 stored, exactly one score', async () => {
    const f = fakes((r) => (r.kind === 'research' ? 'hold' : 'ok'));
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    s.start();
    await flush();
    const first = f.of(A, 'research')[0];
    s.svc.run(A, 'research');
    // the abort is not honoured by this fake, so free a slot via job B
    f.of(B, 'research')[0].resolve();
    await flush();
    const second = f.of(A, 'research')[1];
    expect(second.run.id).not.toBe(first.run.id);
    first.resolve();
    await flush();
    expect(runsOf(A, 'score')).toEqual([]);
    second.resolve();
    await flush();
    const rs = runsOf(A, 'research');
    expect(rs.map((r) => [r.state, r.outputJson !== null])).toEqual([['superseded', false], ['done', true]]);
    expect(runsOf(A, 'score')).toHaveLength(1);
    expect(statusOf(A)).toBe('ingested');
  });

  it('superseded run rejecting with its abort reason stays superseded, never requeued; one call per run', async () => {
    const f = fakes((r) => (r.kind === 'read' && r.id === 1 ? 'hold' : 'ok'));
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    s.start();
    await flush();
    const [held] = f.held();
    const jobId = held.run.jobId;
    s.svc.run(jobId, 'read');
    await flush();
    held.reject(held.signal.reason);
    await flush();
    const reads = runsOf(jobId, 'read');
    expect(reads[0]).toMatchObject({ state: 'superseded', attempts: 1, errorKind: null });
    expect(reads[1]).toMatchObject({ state: 'done' });
    for (const r of reads) expect(f.calls.filter((c) => c.run.id === r.id)).toHaveLength(1);
    expect(s.pipe.state().aiPaused).toBeUndefined();
    for (const id of [A, B]) expect(statusOf(id)).toBe('ingested');
  });

  it('superseded run throwing ai_auth -> no pause; other work continues', async () => {
    // Only each job's first research run (the ingest chain's) is held.
    const f = fakes((r) => (r.kind === 'research' && runsOf(r.jobId, 'research')[0].id === r.id ? 'hold' : 'ok'));
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    s.start();
    await flush();
    const h = f.of(A, 'research')[0];
    s.svc.run(A, 'research');
    await flush();
    h.reject(err('ai_auth', 'logged out'));
    await flush();
    expect(s.pipe.state().aiPaused).toBeUndefined();
    expect(runsOf(A, 'research')[0]).toMatchObject({ state: 'superseded', attempts: 1 });
    f.of(B, 'research')[0].resolve();
    await flush();
    expect(statusOf(A)).toBe('ingested');
    expect(statusOf(B)).toBe('ingested');
  });

  it('a supersede rolled back with its outer transaction does not abort the live run', async () => {
    const f = fakes((r) => (r.kind === 'research' ? 'hold' : 'ok'));
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    s.start();
    await flush();
    const h = f.of(A, 'research')[0];
    expect(() => db().transaction(() => {
      s.pipe.enqueue(A, 'research');
      throw new Error('outer failed');
    })).toThrow('outer failed');
    await flush();
    expect(h.signal.aborted).toBe(false);
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'running' }]);
    h.resolve();
    f.of(B, 'research')[0].resolve();
    await flush();
    for (const id of [A, B]) expect(statusOf(id)).toBe('ingested');
  });

  it('a run superseded during the claim pass (by gate code) is neither claimed nor blocked', async () => {
    let A = 0;
    const f = fakes((r) => (r.jobId === A && r.kind === 'research' ? err('unknown') : 'ok'));
    const gate = openLane();
    const s = system(f, { gate });
    const [a] = mkJobs(s.svc, 1);
    const [B] = s.svc.create(['https://www.linkedin.com/jobs/view/77/'], false).created.map((c) => c.id);
    A = a;
    s.start();
    await flush();
    // A: research failed. Queue a score for A (would be blocked) behind a read for B (gate runs first).
    s.pipe.pauseAi('ai_quota', 'hold claims');
    s.svc.run(B, 'read');
    s.svc.run(A, 'score');
    const scoreId = runsOf(A, 'score')[0].id;
    let fired = false;
    const canStart = gate.canStart.bind(gate);
    gate.canStart = (now) => {
      if (!fired) {
        fired = true;
        s.pipe.enqueue(B, 'read'); // supersedes the very run being examined
        s.pipe.enqueue(A, 'score'); // supersedes the score queued later in this pass
      }
      return canStart(now);
    };
    s.pipe.resumeAi();
    await flush();
    const bReads = runsOf(B, 'read');
    expect(bReads.at(-2)).toMatchObject({ state: 'superseded', attempts: 0 });
    expect(f.calls.filter((c) => c.run.id === bReads.at(-2)?.id)).toHaveLength(0);
    expect(runsOf(A, 'score').find((r) => r.id === scoreId)).toMatchObject({ state: 'superseded', errorKind: null });
  });

  it('read re-run supersedes queued research and score; research re-run supersedes score but not read', async () => {
    const f = fakes((r) => (r.kind === 'score' ? 'hold' : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.pipe.pauseAi('ai_quota', 'limit');
    s.svc.run(A, 'research');
    expect(runsOf(A, 'score')[0].state).toBe('superseded');
    expect(runsOf(A, 'read').map((r) => r.state)).toEqual(['done']);
    s.svc.run(A, 'read');
    expect(runsOf(A, 'research').map((r) => r.state)).toEqual(['done', 'superseded']);
    expect(runsOf(A, 'read').map((r) => r.state)).toEqual(['done', 'queued']);
  });

  it('round runs are superseded per round, not across rounds', () => {
    const f = fakes();
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    const r1 = db().insert(rounds).values({ jobId: A, n: 1, kind: 'tech' }).returning().get().id;
    const r2 = db().insert(rounds).values({ jobId: A, n: 2, kind: 'tech' }).returning().get().id;
    s.pipe.enqueue(A, 'round', r1);
    s.pipe.enqueue(A, 'round', r2);
    s.pipe.enqueue(A, 'round', r1);
    expect(runsOf(A, 'round').map((r) => [r.roundId, r.state])).toEqual([[r1, 'superseded'], [r2, 'queued'], [r1, 'queued']]);
    s.pipe.enqueue(A, 'research');
    expect(runsOf(A, 'read')[0].state).toBe('queued');
  });
});

describe('I16 pauses', () => {
  const PAUSE: ErrorKind[] = ['ai_auth', 'ai_quota', 'ai_billing', 'ai_config', 'ai_cli_missing'];
  it.each(PAUSE)('%s -> queued, attempts unchanged, aiPaused, no claims of any kind; resumeAi claims', async (kind) => {
    let A = 0;
    let once = true;
    const f = fakes((r) => (r.jobId === A && r.kind === 'research' && once ? ((once = false), err(kind, 'msg ' + kind)) : r.kind === 'read' && r.jobId !== A ? 'hold' : 'ok'));
    const s = system(f);
    const [a] = mkJobs(s.svc, 1);
    A = a;
    s.start();
    await flush();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'queued', attempts: 0, errorKind: null }]);
    expect(s.pipe.state()).toMatchObject({ aiPaused: { kind, message: 'msg ' + kind }, inFlightAi: 0 });
    const before = f.calls.length;
    const [B] = mkJobs(s.svc, 1); // a read of another job: page loads are claims too
    s.svc.run(A, 'score');
    await flush();
    expect(f.calls.length).toBe(before);
    expect(runsOf(B, 'read')).toMatchObject([{ state: 'queued' }]);
    s.pipe.resumeAi();
    await flush();
    expect(s.pipe.state().aiPaused).toBeUndefined();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'done', attempts: 1 }]);
    expect(f.of(B, 'read')).toHaveLength(1);
  });

  describe('stale auth failures (authEpoch)', () => {
    /** One research held in flight; returns what the test needs to sign in and then fail it. */
    async function held(kind: ErrorKind) {
      let A = 0;
      const f = fakes((r, nth) => (r.jobId === A && r.kind === 'research' && nth === 1 ? 'hold' : 'ok'));
      const s = system(f);
      const [a] = mkJobs(s.svc, 1);
      A = a;
      s.start();
      await flush();
      expect(f.of(A, 'research')).toHaveLength(1);
      return { s, f, A, fail: async () => { f.of(A, 'research')[0].reject(err(kind, 'old login')); await flush(); } };
    }

    it('an ai_auth failure of a call started before a sign-in does not pause; the row retries with the new login', async () => {
      const { s, f, A, fail } = await held('ai_auth');
      s.pipe.resumeAi({ signedIn: true }); // nothing is paused yet: the epoch still moves
      await fail();
      expect(s.pipe.state().aiPaused).toBeUndefined();
      expect(f.of(A, 'research')).toHaveLength(2);
      expect(runsOf(A, 'research')).toMatchObject([{ state: 'done' }]);
    });

    it('a current-epoch ai_auth failure pauses (control)', async () => {
      const { s, fail } = await held('ai_auth');
      await fail();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_auth' });
    });

    it('a call started AFTER the sign-in that fails ai_auth pauses', async () => {
      let A = 0;
      const f = fakes((r) => (r.jobId === A && r.kind === 'research' ? 'hold' : 'ok'));
      const s = system(f);
      s.pipe.resumeAi({ signedIn: true });
      const [a] = mkJobs(s.svc, 1);
      A = a;
      s.start();
      await flush();
      f.of(A, 'research')[0].reject(err('ai_auth', 'logged out again'));
      await flush();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_auth' });
    });

    it('a plain resumeAi() is not a sign-in: it does not outdate the call', async () => {
      const { s, fail } = await held('ai_auth');
      s.pipe.resumeAi();
      await fail();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_auth' });
    });

    it('other pause kinds are never ignored, whatever the epoch', async () => {
      const { s, fail } = await held('ai_quota');
      s.pipe.resumeAi({ signedIn: true });
      await fail();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_quota' });
    });

    it('a sign-in while paused clears the pause and bumps the epoch', async () => {
      const f = fakes();
      const s = system(f);
      s.pipe.pauseAi('ai_auth', 'out');
      expect(s.pipe.state().aiPaused).toBeDefined();
      s.pipe.resumeAi({ signedIn: true });
      expect(s.pipe.state().aiPaused).toBeUndefined();
      expect(s.pipe.authEpoch).toBe(1);
    });

    it('pauseAi without an epoch (no call to date) always pauses', () => {
      const s = system(fakes());
      s.pipe.resumeAi({ signedIn: true });
      s.pipe.pauseAi('ai_auth', 'x');
      expect(s.pipe.state().aiPaused).toBeDefined();
    });
  });

  it('unknown carrying overloaded data -> normal attempt, no pause', async () => {
    let A = 0;
    const f = fakes((r, nth) => (r.jobId === A && r.kind === 'research' && nth === 1 ? err('unknown', 'Overloaded', { data: { type: 'overloaded_error' }, statusCode: 529 }) : 'ok'));
    const s = system(f);
    const ids = mkJobs(s.svc, 2);
    A = ids[0];
    s.start();
    await flush();
    expect(s.pipe.state().aiPaused).toBeUndefined();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'done', attempts: 2 }]);
    expect(f.of(A, 'research')).toHaveLength(2);
    for (const id of ids) expect(statusOf(id)).toBe('ingested');
  });

  it('hard-fail kinds fail at once with no retry', async () => {
    const KINDS = ['needs_login', 'removed', 'too_little_text', 'chrome_locked', 'site_blocked'];
    const f = fakes((r) => (r.kind === 'read' ? err(KINDS[(r.jobId - 1) % 5]) : 'ok'));
    const s = system(f);
    const ids = mkJobs(s.svc, 5);
    s.start();
    await flush();
    for (const id of ids) {
      expect(runsOf(id, 'read')).toMatchObject([{ state: 'failed', attempts: 1, errorKind: KINDS[(id - 1) % 5] }]);
      expect(f.of(id, 'read')).toHaveLength(1);
    }
  });

  it('a Superseded error from a run that is still running is an ordinary unknown failure', async () => {
    let A = 0;
    const f = fakes((r) => (r.jobId === A && r.kind === 'read' ? new Superseded() : 'ok'));
    const s = system(f);
    const ids = mkJobs(s.svc, 2);
    A = ids[0];
    s.start();
    await flush();
    expect(runsOf(A, 'read')).toMatchObject([{ state: 'failed', attempts: 2, errorKind: 'unknown' }]);
    expect(statusOf(ids[1])).toBe('ingested');
  });

  it('a throwing classifier counts as unknown, never strands the run', async () => {
    let A = 0;
    const f = fakes((r) => (r.jobId === A && r.kind === 'read' ? err('ai_auth') : 'ok'));
    const s = system(f, { classify: () => { throw new Error('classifier bug'); } });
    const ids = mkJobs(s.svc, 2);
    A = ids[0];
    s.start();
    await flush();
    expect(runsOf(A, 'read')).toMatchObject([{ state: 'failed', attempts: 2, errorKind: 'unknown' }]);
    expect(s.pipe.state().aiPaused).toBeUndefined();
    expect(statusOf(ids[1])).toBe('ingested');
  });
});

describe('linkedinReadQueued', () => {
  const linkedin = 'https://www.linkedin.com/jobs/view/1';
  const job = (url: string) => handle.db.insert(jobs).values({ url, urlKey: url, status: 'initialized', createdAt: new Date(), statusChangedAt: new Date() }).returning({ id: jobs.id }).get().id;
  const queued = (jobId: number, kind = 'read', state = 'queued') => handle.db.insert(runs).values({ jobId, kind, state, createdAt: new Date() }).run();

  it('is true for a queued LinkedIn read only, and not while Claude is paused', () => {
    const s = system(fakes());
    expect(s.pipe.linkedinReadQueued()).toBe(false);
    queued(job('https://a.com/1'));
    queued(job(linkedin), 'read', 'running');
    queued(job(`${linkedin}2`), 'score');
    expect(s.pipe.linkedinReadQueued()).toBe(false);
    queued(job(`${linkedin}3`));
    expect(s.pipe.linkedinReadQueued()).toBe(true);
    s.pipe.pauseAi('ai_auth', 'x');
    expect(s.pipe.linkedinReadQueued()).toBe(false);
  });
});

describe('LinkedIn gate', () => {
  const li = (svc: JobsService, n: number) =>
    svc.create(Array.from({ length: n }, (_, i) => `https://www.linkedin.com/jobs/view/${100 + i}/`), false).created.map((c) => c.id);
  /** Starts and lets the boot probe settle on a throwaway job, so lane gates are not masked by probe mode (R5). */
  const warm = async (s: ReturnType<typeof system>) => {
    mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(s.pipe.state().inFlightAi).toBe(0);
  };

  it('linkedin_login fails only that read (Give PDF or text), and never pauses LinkedIn reading for other posts', async () => {
    const f = fakes((r) => (r.kind === 'read' && r.jobId === 1 ? err('linkedin_login') : 'ok'));
    const lane = openLane();
    const s = system(f, { gate: lane });
    const [L1, L2] = li(s.svc, 2);
    s.start();
    await flush();
    expect(runsOf(L1, 'read')).toMatchObject([{ state: 'failed', errorKind: 'linkedin_login' }]);
    expect(f.of(L1, 'read')).toHaveLength(1); // a hard fail: no retry loop opening the login window again
    expect(statusOf(L2)).toBe('ingested');
  });

  it('one lane run at a time: boot gap, an outside holder, and the pipeline\'s own hold all block the claim', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const f = fakes((r) => (r.kind === 'read' && r.jobId !== 1 ? 'hold' : 'ok'));
      const lane = new LinkedinLane(() => Date.now(), () => 0); // boots now: 30 s gap
      const s = system(f, { gate: lane });
      await warm(s);
      const [L1, L2] = li(s.svc, 2);
      const lanes = () => f.calls.filter((c) => c.run.jobId === L1 || c.run.jobId === L2).map((c) => c.run.jobId);
      await flush();
      expect(lanes()).toEqual([]); // boot gap not elapsed
      vi.setSystemTime(Date.now() + 31_000);
      const importHold = lane.hold(); // an outside holder
      s.pipe.tick();
      await flush();
      expect(lanes()).toEqual([]);
      importHold();
      s.pipe.tick();
      await flush();
      expect(lanes()).toEqual([L1]);
      expect(lane.busy).toBe(true); // the import sees the pipeline's hold
      s.pipe.tick();
      await flush();
      expect(lanes()).toEqual([L1]);
      f.held()[0].resolve();
      await flush();
      expect(f.of(L2, 'read')).toHaveLength(1);
      f.held()[0].resolve();
      await flush();
      expect(lane.busy).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a lane run that is superseded keeps the lane until its call settles', async () => {
    let L1 = 0;
    const f = fakes((r) => (r.kind === 'read' && r.jobId === L1 && r.attempts === 1 && f.of(L1, 'read').length === 1 ? 'hold' : 'ok'));
    const lane = openLane();
    const s = system(f, { gate: lane });
    await warm(s);
    const [a, L2] = li(s.svc, 2);
    L1 = a;
    await flush();
    expect(f.of(L1, 'read')).toHaveLength(1);
    s.svc.run(L1, 'read');
    await flush();
    expect(f.of(L2, 'read')).toHaveLength(0);
    expect(lane.busy).toBe(true);
    f.held()[0].reject(new Superseded());
    await flush();
    expect(f.of(L2, 'read')).toHaveLength(1);
  });

  it('a lane run that fails releases the lane (hold released on every settle path)', async () => {
    const f = fakes((r) => (r.kind === 'read' && r.jobId !== 1 ? err('needs_login') : 'ok'));
    const lane = openLane();
    const s = system(f, { gate: lane });
    await warm(s);
    const [L1, L2] = li(s.svc, 2);
    await flush();
    expect(runsOf(L1, 'read')).toMatchObject([{ state: 'failed' }]);
    expect(runsOf(L2, 'read')).toMatchObject([{ state: 'failed' }]);
    expect(lane.busy).toBe(false);
  });

  it('headless reads share one page lane', async () => {
    const f = fakes((r) => (r.kind === 'read' && r.jobId !== 1 ? 'hold' : 'ok'));
    const s = system(f);
    await warm(s);
    const [, B] = mkJobs(s.svc, 3);
    await flush();
    expect(f.held()).toHaveLength(1);
    expect(s.pipe.state().inFlightAi).toBe(1);
    f.held()[0].resolve();
    await flush();
    expect(f.of(B, 'read')).toHaveLength(1);
  });

  it('a round run without a round row is never claimed', async () => {
    const f = fakes();
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.pipe.enqueue(A, 'round');
    s.start();
    await flush();
    expect(f.calls.filter((c) => c.run.kind === 'round')).toHaveLength(0);
    const r = db().insert(rounds).values({ jobId: A, n: 1, kind: 'tech' }).returning().get().id;
    s.pipe.enqueue(A, 'round', r);
    await flush();
    expect(f.calls.filter((c) => c.run.kind === 'round').map((c) => c.run.roundId)).toEqual([r]);
  });
});

describe('score claim', () => {
  it('the score snapshot holds the approved text while on, the upload while off (I1, backlog 246)', async () => {
    db().update(profile).set({ resumeText: 'UPLOADED' }).run();
    db().insert(resumes).values({ jobId: null, approvedJson: '{}', approvedText: 'GENERAL', approvedPdf: Buffer.from('%PDF-g'), approvedHash: 'x', approvedAt: new Date(5), updatedAt: new Date(5) }).run();
    const f = fakes((r) => (r.kind === 'score' ? 'hold' : 'ok'));
    const s = system(f);
    const snapshot = async (enabled: boolean) => {
      putCareer(handle, { enabled });
      const [job] = mkJobs(s.svc, 1);
      s.start();
      await flush();
      const read = f.of(job, 'score')[0].profile;
      f.of(job, 'score')[0].resolve();
      await flush();
      return read;
    };
    expect(await snapshot(true)).toMatchObject({ resumeText: 'GENERAL' });
    expect(await snapshot(false)).toMatchObject({ resumeText: 'UPLOADED' });
  });

  it('snapshots the profile at claim and stores profile_version', async () => {
    db().update(profile).set({ version: 4, prefsJson: '{"a":1}', resumeText: 'cv', linkedinText: 'li' }).run();
    const f = fakes((r) => (r.kind === 'score' ? 'hold' : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    const [c] = f.of(A, 'score');
    expect(c.profile).toEqual({ version: 4, prefsJson: '{"a":1}', resumeText: 'cv', linkedinText: 'li' });
    expect(f.of(A, 'read')[0].profile).toBeUndefined();
    db().update(profile).set({ version: 5 }).run();
    c.resolve();
    await flush();
    expect(runsOf(A, 'score')[0]).toMatchObject({ state: 'done', profileVersion: 4, model: 'fake' });
    expect(runsOf(A, 'read')[0].profileVersion).toBeNull();
  });
});

describe('JobsService integration', () => {

  it('I4: a read that failed, then a retried read that succeeds -> research runs, not blocked by the older failure', async () => {
    let failRead = true;
    const f = fakes((r) => (r.kind === 'read' && failRead ? err('needs_login') : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(runsOf(A, 'read')).toMatchObject([{ state: 'failed', errorKind: 'needs_login' }]);
    failRead = false;
    s.svc.run(A, 'read');
    await flush();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'done' }]);
    expect(runsOf(A).filter((r) => r.errorKind === 'blocked')).toEqual([]);
    expect(statusOf(A)).toBe('ingested');
  });

  it('I4: research waits while a re-run read is in flight, even though an older read is done', async () => {
    let holdRead = false;
    const f = fakes((r) => (r.kind === 'read' && holdRead ? 'hold' : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(statusOf(A)).toBe('ingested');
    holdRead = true;
    s.svc.run(A, 'read');
    await flush();
    s.svc.run(A, 'research');
    await flush();
    expect(runsOf(A, 'research').at(-1)).toMatchObject({ state: 'queued' });
    expect(f.of(A, 'research')).toHaveLength(1); // only the first ingest's research ran
  });

  it('create inserts the job and its read run in one transaction', () => {
    const f = fakes();
    const s = system(f);
    const orig = s.pipe.enqueue.bind(s.pipe);
    s.pipe.enqueue = () => { throw new Error('enqueue failed'); };
    expect(() => mkJobs(s.svc, 1)).toThrow('enqueue failed');
    expect(db().select().from(jobs).all()).toEqual([]);
    s.pipe.enqueue = orig;
    const [A] = mkJobs(s.svc, 1);
    expect(runsOf(A)).toMatchObject([{ kind: 'read', state: 'queued', attempts: 0 }]);
  });

  it('setSource updates the text and enqueues read in one transaction', async () => {
    const f = fakes();
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.pipe.enqueue = () => { throw new Error('enqueue failed'); };
    await expect(s.svc.setSource(A, { text: 'pasted' })).rejects.toThrow('enqueue failed');
    expect(db().select().from(jobs).where(eq(jobs.id, A)).get()?.sourceText).toBeNull();
  });

  it('a failed run shows as an error only while it is the newest run of its kind', () => {
    const f = fakes();
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    db().update(runs).set({ state: 'failed', errorKind: 'needs_login', error: 'x' }).where(eq(runs.jobId, A)).run();
    expect(s.svc.list().jobs[0].error?.kind).toBe('needs_login');
    s.pipe.enqueue(A, 'read');
    db().update(runs).set({ state: 'done' }).where(eq(runs.state, 'queued')).run();
    db().insert(runs).values({ jobId: A, kind: 'research', state: 'superseded', createdAt: new Date() }).run();
    expect(s.svc.list().jobs[0].error).toBeUndefined();
  });

  it('drag-independent (I15): rescoring an Applied job leaves it applied, no event', async () => {
    const home2 = mkdtempSync(join(tmpdir(), 'jh-pipe-nest-'));
    process.env.JOB_HUNT_HOME = home2;
    const f = fakes();
    const mod = await Test.createTestingModule({ imports: [DbModule, JobsModule] })
      .overrideProvider(PIPELINE_HANDLERS).useValue(f.handlers).compile();
    Logger.overrideLogger(false); // compile() installs Nest's testing logger, which prints ERROR lines the later specs expect
    const app = await mod.init();
    try {
      const pipe = app.get(PipelineService);
      const svc = app.get(JobsService);
      const h = app.get<DbHandle>(DB);
      pipe.start();
      const [A] = svc.create(['https://x.com/j/1'], false).created.map((c) => c.id);
      await flush();
      expect(h.db.select().from(jobs).where(eq(jobs.id, A)).get()?.status).toBe('ingested');
      svc.setStatus(A, 'applied', 'user');
      const ev = h.db.select().from(statusEvents).all().length;
      svc.run(A, 'score');
      await flush();
      const scores = h.db.select().from(runs).where(eq(runs.kind, 'score')).all();
      expect(scores.map((r) => r.state)).toEqual(['done', 'done']);
      expect(h.db.select().from(jobs).where(eq(jobs.id, A)).get()?.status).toBe('applied');
      expect(h.db.select().from(statusEvents).all()).toHaveLength(ev);
      pipe.stop();
    } finally {
      await app.close();
      delete process.env.JOB_HUNT_HOME;
      rmSync(home2, { recursive: true, force: true });
    }
  });
});

describe('score-done hook', () => {
  it('score-done hook receives this run\'s score, null for an output-less run', async () => {
    const f = fakes();
    const s = system(f);
    const got: [number, number | null][] = [];
    s.pipe.onScoreDone((id, score) => void got.push([id, score]));
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(got).toEqual([[A, 7]]);
    f.handlers.score = async () => ({ output: null });
    s.svc.run(A, 'score');
    await flush();
    expect(got).toEqual([[A, 7], [A, null]]);
  });
});

describe('fix round 1', () => {
  it('a throwing onScoreDone hook routes the run through fail: retried, then failed; other jobs proceed', async () => {
    let A = 0;
    const f = fakes();
    const s = system(f);
    s.pipe.onScoreDone((id) => { if (id === A) throw new Error('hook boom'); });
    const ids = mkJobs(s.svc, 3);
    A = ids[1];
    s.start();
    await flush();
    expect(f.of(A, 'score')).toHaveLength(2);
    expect(runsOf(A, 'score')).toMatchObject([{ state: 'failed', attempts: 2, errorKind: 'unknown', outputJson: null }]);
    expect(runsOf(A, 'score')[0].error?.split('\n')[0]).toBe('hook boom');
    expect(statusOf(A)).toBe('initialized');
    expect(s.pipe.state().inFlightAi).toBe(0);
    for (const id of [ids[0], ids[2]]) expect(statusOf(id)).toBe('ingested');
  });

  it('an output JSON.stringify cannot serialise routes the run through fail; other jobs proceed', async () => {
    let A = 0;
    const f = fakes();
    const research = f.handlers.research;
    f.handlers.research = (run, ctx) => (run.jobId === A ? Promise.resolve({ output: { n: BigInt(1) } }) : research(run, ctx));
    const s = system(f);
    const ids = mkJobs(s.svc, 3);
    A = ids[1];
    s.start();
    await flush();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'failed', attempts: 2, errorKind: 'unknown', outputJson: null }]);
    expect(runsOf(A, 'research')[0].error).toMatch(/BigInt/);
    expect(runsOf(A, 'score')).toEqual([]);
    expect(s.pipe.state().inFlightAi).toBe(0);
    for (const id of [ids[0], ids[2]]) expect(statusOf(id)).toBe('ingested');
  });

  // 4 jobs: reads succeed, research is logged out. Leaves read3, read4, research1, research2 queued and AI paused.
  async function pausedByAuth() {
    const f1 = fakes((r) => (r.kind === 'research' ? err('ai_auth') : 'ok'));
    const s1 = system(f1);
    const ids = mkJobs(s1.svc, 4);
    s1.start();
    await flush();
    expect(s1.pipe.state().aiPaused?.kind).toBe('ai_auth');
    s1.pipe.stop();
    expect(queued().length).toBeGreaterThanOrEqual(3);
    return ids;
  }
  const queued = () => db().select().from(runs).where(eq(runs.state, 'queued')).all();

  it('probe after start(): exactly 1 AI call before the pause is set again', async () => {
    await pausedByAuth();
    const f2 = fakes(() => err('ai_auth')); // still logged out, every kind
    const s2 = system(f2);
    s2.start();
    await flush();
    expect(f2.calls).toHaveLength(1);
    expect(s2.pipe.state()).toMatchObject({ aiPaused: { kind: 'ai_auth' }, inFlightAi: 0 });
  });

  it('probe after resumeAi() with the error persisting: exactly 1 call', async () => {
    await pausedByAuth();
    const f2 = fakes(() => err('ai_auth'));
    const s2 = system(f2);
    s2.start();
    await flush();
    s2.pipe.resumeAi();
    await flush();
    expect(f2.calls).toHaveLength(2);
    expect(s2.pipe.state().aiPaused?.kind).toBe('ai_auth');
  });

  it('probe after resumeAi() with the error gone: one call alone, then the cap returns to 2', async () => {
    await pausedByAuth();
    let mode: 'auth' | 'hold' = 'auth';
    const f2 = fakes(() => (mode === 'auth' ? err('ai_auth') : 'hold'));
    const s2 = system(f2);
    s2.start();
    await flush();
    expect(f2.calls).toHaveLength(1);
    mode = 'hold';
    s2.pipe.resumeAi();
    await flush();
    expect(f2.held()).toHaveLength(1);
    s2.pipe.tick();
    await flush();
    expect(f2.held()).toHaveLength(1);
    f2.held()[0].resolve();
    await flush();
    expect(f2.held()).toHaveLength(2);
    expect(s2.pipe.state()).toMatchObject({ inFlightAi: 2 });
    expect(s2.pipe.state().aiPaused).toBeUndefined();
  });

  it('probe holds the second slot while in flight, then a good probe restores the cap of 2', async () => {
    await pausedByAuth();
    let gate = true;
    const f2 = fakes(() => (gate ? 'hold' : 'ok'));
    const s2 = system(f2);
    s2.start();
    await flush();
    expect(f2.held()).toHaveLength(1);
    s2.pipe.tick();
    await flush();
    expect(f2.held()).toHaveLength(1);
    f2.held()[0].resolve();
    await flush();
    expect(f2.held()).toHaveLength(2);
    gate = false;
    while (f2.held().length) {
      for (const c of f2.held()) c.resolve();
      await flush();
    }
    expect(s2.pipe.state().aiPaused).toBeUndefined();
    expect(db().select().from(jobs).all().every((j) => j.status === 'ingested')).toBe(true);
  });

  it.each(['resolve', 'reject'] as const)(
    'a stale attempt that %ss after a same-instance stop/start cannot write, end the probe, or orphan the new controller',
    async (how) => {
      let A = 0;
      const f = fakes((r) => (r.jobId === A && r.kind === 'research' ? 'hold' : 'ok'));
      const s = system(f);
      const [a, B] = mkJobs(s.svc, 2);
      A = a;
      s.start();
      await flush();
      expect(statusOf(B)).toBe('ingested');
      const [oldA] = f.of(A, 'research');
      s.pipe.stop();
      s.pipe.start(); // boot re-queues A's research; the probe re-claims it as attempt 2 while oldA still holds a slot
      await flush();
      const newA = f.of(A, 'research')[1];
      expect(newA.run.attempts).toBe(2);
      const [C] = mkJobs(s.svc, 1);
      if (how === 'resolve') oldA.resolve();
      else oldA.reject(err('unknown', 'stale'));
      await flush();
      expect(runsOf(A, 'research')).toMatchObject([{ state: 'running', attempts: 2, outputJson: null, errorKind: null }]);
      expect(runsOf(A, 'score')).toEqual([]);
      expect(f.of(C, 'read')).toHaveLength(0); // the probe (newA) is still in flight
      s.svc.run(A, 'research');
      await flush();
      expect(newA.signal.aborted).toBe(true);
    },
  );
});

describe('R6/R7 probe mode ends unless the probe settled with a pause kind, a reader kind, or superseded', () => {
  /** A: queued read (claimed first, the probe). B, C: read done, research queued. */
  const seed = (svc: JobsService) => {
    const [A, B, C] = mkJobs(svc, 3);
    for (const id of [B, C]) {
      db().update(runs).set({ state: 'done', outputJson: JSON.stringify(OUT.read) }).where(eq(runs.jobId, id)).run();
      db().insert(runs).values({ jobId: id, kind: 'research', state: 'queued', attempts: 0, createdAt: new Date() }).run();
    }
    return { A, B, C };
  };
  const heldKinds = (f: ReturnType<typeof fakes>) => f.held().map((c) => `${c.run.jobId}:${c.run.kind}`);

  /** Ruling R7: every error kind a probe can settle with, and whether probe mode survives it. A new kind fails here. */
  const R7: Record<Exclude<ErrorKind, 'ai_auth' | 'ai_quota' | 'ai_billing' | 'ai_config' | 'ai_cli_missing'>, 'keeps' | 'ends'> = {
    needs_login: 'keeps', removed: 'keeps', too_little_text: 'keeps', chrome_locked: 'keeps', linkedin_login: 'keeps', site_blocked: 'keeps',
    // never a handler outcome (the queue writes them itself): unrecognised as AI evidence, so probe mode stays
    blocked: 'keeps', interrupted: 'keeps',
    ai_timeout: 'ends', unknown: 'ends',
  };
  it('R7 table covers every non-pause ErrorKind', () => {
    const PAUSE = ['ai_auth', 'ai_quota', 'ai_billing', 'ai_config', 'ai_cli_missing'];
    expect(Object.keys(R7).sort()).toEqual(ErrorKindEnum.options.filter((k) => !PAUSE.includes(k)).sort());
  });

  it.each(Object.entries(R7))('a probe that settles with %s %s probe mode', async (kind, want) => {
    let A = 0;
    const f = fakes((r, nth) => (r.jobId === A && r.kind === 'read' && nth === 1 ? err(kind) : 'hold'));
    const s = system(f);
    A = seed(s.svc).A;
    s.start();
    await flush();
    expect(f.calls[0].run.jobId).toBe(A);
    if (want === 'ends') {
      expect(f.held()).toHaveLength(2); // cap 2 at once
      return;
    }
    expect(f.held()).toHaveLength(1);
    s.pipe.tick();
    await flush();
    expect(f.held()).toHaveLength(1);
    f.held()[0].resolve(); // this probe reached the AI and succeeded: cap 2 returns
    await flush();
    expect(f.held()).toHaveLength(2);
  });

  it('a probe whose read reached the AI, then failed as removed (not a job posting), ends probe mode', async () => {
    let A = 0;
    const f = fakes((r, nth) => (r.jobId === A && r.kind === 'read' && nth === 1 ? new ReaderError('removed', {}, true) : 'hold'));
    const s = system(f);
    A = seed(s.svc).A;
    s.start();
    await flush();
    expect(f.calls[0].run.jobId).toBe(A);
    expect(runsOf(A, 'read')).toMatchObject([{ state: 'failed', errorKind: 'removed' }]);
    expect(f.held()).toHaveLength(2); // cap 2 at once
  });

  it('a probe that succeeds ends probe mode: cap 2', async () => {
    let A = 0;
    const f = fakes((r) => (r.jobId === A && r.kind === 'read' ? 'ok' : 'hold'));
    const s = system(f);
    A = seed(s.svc).A;
    s.start();
    await flush();
    expect(f.held()).toHaveLength(2);
    expect(f.held().every((c) => c.run.kind === 'research' || c.run.jobId === A)).toBe(true);
  });

  it('an unknown probe that is no longer current (superseded meanwhile) keeps probe mode', async () => {
    const f = fakes(() => 'hold');
    const s = system(f);
    const ids = seed(s.svc);
    s.start();
    await flush();
    s.svc.run(ids.A, 'read');
    await flush();
    f.of(ids.A, 'read')[0].reject(err('unknown'));
    await flush();
    expect(f.held()).toHaveLength(1);
  });

  it.each(['its abort reason', 'ai_timeout', 'success'] as const)('a probe that is superseded keeps probe mode (it settles with %s)', async (how) => {
    let A = 0;
    const f = fakes(() => 'hold');
    const s = system(f);
    const ids = seed(s.svc);
    A = ids.A;
    s.start();
    await flush();
    expect(heldKinds(f)).toEqual([`${A}:read`]);
    s.svc.run(A, 'read');
    await flush();
    const old = f.of(A, 'read')[0];
    expect(old.signal.aborted).toBe(true);
    if (how === 'success') old.resolve();
    else old.reject(how === 'ai_timeout' ? err('ai_timeout') : old.signal.reason);
    await flush();
    expect(f.held()).toHaveLength(1);
    expect(heldKinds(f)).toEqual([`${ids.B}:research`]);
  });

  it('an empty-profile score (no AI call) does not end probe mode', async () => {
    const f = fakes((r) => (r.jobId === 1 ? 'ok' : 'hold'));
    const s = system(f);
    mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.pipe.pauseAi('ai_quota', 'limit');
    const [B, C] = mkJobs(s.svc, 2);
    // Oldest queued run is job 1's own re-score, answered with no output and no AI call (the empty-profile handler).
    f.handlers.score = async () => ({ output: null });
    s.svc.run(1, 'score');
    for (const id of [B, C]) {
      db().update(runs).set({ state: 'done', outputJson: JSON.stringify(OUT.read) }).where(eq(runs.jobId, id)).run();
      db().insert(runs).values({ jobId: id, kind: 'research', state: 'queued', attempts: 0, createdAt: new Date() }).run();
    }
    s.pipe.resumeAi();
    await flush();
    expect(runsOf(1, 'score').at(-1)).toMatchObject({ state: 'done', outputJson: 'null' });
    expect(f.held()).toHaveLength(1); // still one probe call
  });

  it('a quick check with no verdict (empty profile or a swallowed failure) does not end probe mode', async () => {
    const f = fakes((r) => (r.jobId === 1 ? 'ok' : 'hold'));
    const s = system(f);
    mkJobs(s.svc, 1);
    s.pipe.pauseAi('ai_quota', 'limit');
    s.start();
    const [B, C] = mkJobs(s.svc, 2);
    f.handlers.screen = async () => ({ output: null });
    db().update(runs).set({ state: 'done', outputJson: JSON.stringify(OUT.read) }).where(eq(runs.jobId, 1)).run();
    s.pipe.enqueue(1, 'screen');
    for (const id of [B, C]) {
      db().update(runs).set({ state: 'done', outputJson: JSON.stringify(OUT.read) }).where(eq(runs.jobId, id)).run();
      db().insert(runs).values({ jobId: id, kind: 'research', state: 'queued', attempts: 0, createdAt: new Date() }).run();
    }
    s.pipe.resumeAi();
    await flush();
    expect(runsOf(1, 'screen').at(-1)).toMatchObject({ state: 'done', outputJson: 'null' });
    expect(f.held()).toHaveLength(1); // the next claim is a probe again: one call alone
  });

  it('resumeAi() without a pause does not enter probe mode', async () => {
    const f = fakes((r) => (r.jobId === 1 ? 'ok' : 'hold'));
    const s = system(f);
    mkJobs(s.svc, 1); // job 1 is the boot probe; it succeeds, so probe mode ends
    s.start();
    await flush();
    expect(statusOf(1)).toBe('ingested');
    s.pipe.resumeAi();
    seed(s.svc);
    s.pipe.tick();
    await flush();
    expect(f.held()).toHaveLength(2);
  });

  it('resumeAi() after a pause does enter probe mode', async () => {
    const f = fakes((r) => (r.jobId === 1 ? 'ok' : 'hold'));
    const s = system(f);
    mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(statusOf(1)).toBe('ingested');
    s.pipe.pauseAi('ai_quota', 'limit');
    s.pipe.resumeAi();
    seed(s.svc);
    s.pipe.tick();
    await flush();
    expect(f.held()).toHaveLength(1);
  });
});

describe('the usage-limit reset resumes the app by itself (backlog 237)', () => {
  /** What Claude sends when the weekly limit is reached: it names the reset clock and its zone. */
  const LIMIT = 'You\'ve hit your weekly limit · resets 12am (America/Chicago)';
  /** 05:00Z is 23:00 in Chicago (UTC-6 in December), so 12am is an hour away and the retry is 06:02Z. */
  const T0 = Date.parse('2026-12-30T05:00:00Z');
  const RETRY = Date.parse('2026-12-30T06:02:00Z');
  const SEVEN_H = 7 * 3_600_000;

  /** Date faked and set, as the lane test above does: only Date is faked, so `flush`'s setImmediate still runs, and the pipeline's own
   * interval stays real. It cannot claim on its own: a pause stops the claim loop, and probe mode holds one call. */
  async function withClock(now: number, fn: () => Promise<void>): Promise<void> {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    try {
      await fn();
    } finally {
      vi.useRealTimers();
    }
  }

  it('a quota pause claims nothing a minute before the reset, and exactly one run at it', async () => {
    await withClock(T0, async () => {
      const f = fakes((r) => (r.kind === 'research' ? 'hold' : 'ok'));
      const s = system(f);
      mkJobs(s.svc, 2);
      s.start();
      await flush();
      expect(f.held()).toHaveLength(2); // two calls in flight, and both meet the limit: two runs wait for the reset
      for (const c of f.held()) c.reject(err('ai_quota', LIMIT));
      await flush();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_quota', message: LIMIT });
      const before = f.calls.length;
      vi.setSystemTime(RETRY - 60_000);
      s.pipe.tick();
      await flush();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_quota' });
      expect(f.calls.length).toBe(before); // nothing is claimed before the reset
      vi.setSystemTime(RETRY);
      s.pipe.tick();
      await flush();
      expect(s.pipe.state().aiPaused).toBeUndefined();
      expect(f.calls.length).toBe(before + 1); // probe mode: one of the two goes alone
      expect(f.held()).toHaveLength(1);
    });
  });

  /** The four pause kinds that must never resume by themselves, whatever the message names. */
  const OTHER_PAUSE: ErrorKind[] = ['ai_auth', 'ai_billing', 'ai_config', 'ai_cli_missing'];
  it.each(OTHER_PAUSE)('%s stays paused 7 hours on, whatever the message says', async (kind) => {
    await withClock(T0, async () => {
      const f = fakes(() => 'hold');
      const s = system(f);
      mkJobs(s.svc, 1);
      s.pipe.pauseAi(kind, LIMIT); // the message names a reset clock; only the kind may set a retry time
      s.start();
      await flush();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind });
      vi.setSystemTime(T0 + SEVEN_H);
      s.pipe.tick();
      await flush();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind });
      expect(f.calls).toHaveLength(0); // nothing claimed: the pause stands
    });
  });

  it('a quota pause then a sign-out pause keeps no retry time', async () => {
    await withClock(T0, async () => {
      const f = fakes(() => 'hold');
      const s = system(f);
      mkJobs(s.svc, 1);
      s.pipe.pauseAi('ai_quota', LIMIT);
      s.pipe.pauseAi('ai_auth', LIMIT); // the later pause replaces the kind, so the retry time must go with it
      s.start();
      await flush();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_auth' });
      vi.setSystemTime(T0 + SEVEN_H);
      s.pipe.tick();
      await flush();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_auth' });
      expect(f.calls).toHaveLength(0);
    });
  });

  it('a limit that still holds pauses again, and its next retry time is set', async () => {
    await withClock(T0, async () => {
      const f = fakes((r) => (r.kind === 'research' ? err('ai_quota', LIMIT) : 'ok'));
      const s = system(f);
      const [A] = mkJobs(s.svc, 1);
      s.start();
      await flush();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_quota' });
      const before = f.calls.length;
      vi.setSystemTime(RETRY);
      s.pipe.tick();
      await flush();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_quota' }); // the one call failed with the limit again
      expect(f.calls.length).toBe(before + 1); // exactly one call was made
      // The clock the message names has just passed, so the new retry time is an hour on. Nothing a minute before it.
      vi.setSystemTime(RETRY + 3_600_000 - 60_000);
      s.pipe.tick();
      await flush();
      expect(f.calls.length).toBe(before + 1);
      vi.setSystemTime(RETRY + 3_600_000);
      s.pipe.tick();
      await flush();
      expect(s.pipe.state().aiPaused).toMatchObject({ kind: 'ai_quota' });
      expect(f.calls.length).toBe(before + 2); // it resumes again
    });
  });
});

describe('R4 stored error text', () => {
  it('a reader error stores its formatted message as line 1, the stack after; list() shows line 1', async () => {
    const f = fakes((r) => (r.kind === 'read' ? new ReaderError('too_little_text', { chars: 120 }) : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    const [line1, line2] = (runsOf(A, 'read')[0].error ?? '').split('\n');
    expect(line1).toBe('Page showed only 120 characters.');
    expect(line2).toBe('ReaderError: Page showed only 120 characters.');
    expect(s.svc.list().jobs[0].error).toEqual({ run: 'read', kind: 'too_little_text', message: 'Page showed only 120 characters.' });
  });

  it.each([
    ['unknown', 'socket hang up', 'socket hang up'],
    ['ai_timeout', 'The operation was aborted due to timeout', 'Timed out after 5 minutes.'],
  ])('%s: line 1 is the user-facing message (%s -> %s); the raw message stays below', async (kind, raw, shown) => {
    const f = fakes((r) => (r.kind === 'read' ? err(kind, raw) : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    const run = runsOf(A, 'read')[0];
    expect(run).toMatchObject({ state: 'failed', errorKind: kind });
    expect(run.error?.split('\n')[0]).toBe(shown);
    expect(run.error).toContain(raw);
    expect(s.svc.list().jobs[0].error?.message).toBe(shown);
  });
});

describe('archiving cancels a job\'s pipeline', () => {
  it('archive supersedes and aborts A\'s running and queued runs, frees its slot, leaves B alone; restore resumes A', async () => {
    const f = fakes(() => 'hold');
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    s.start();
    await flush();
    expect(f.held().map((c) => c.run.jobId)).toEqual([A]); // reads go one at a time: B waits behind A
    // A also has a queued run behind its running read (the queue's own: a request finds the read live and adds nothing).
    s.pipe.enqueue(A, 'score');
    s.svc.patch(A, { archived: true });
    await flush();
    expect(runsOf(A).map((r) => r.state)).toEqual(['superseded', 'superseded']);
    expect(f.of(A, 'read')[0].signal.aborted).toBe(true);
    // The slot is freed when A's aborted call settles (as a real handler does on abort): then B's read starts and is not aborted.
    expect(runsOf(B, 'read')).toMatchObject([{ state: 'queued' }]);
    f.of(A, 'read')[0].reject(f.of(A, 'read')[0].signal.reason);
    await flush();
    expect(runsOf(B, 'read')).toMatchObject([{ state: 'running' }]);
    expect(f.of(B, 'read')[0].signal.aborted).toBe(false);
    s.svc.patch(A, { archived: false });
    await flush();
    expect(runsOf(A, 'read').map((r) => r.state)).toEqual(['superseded', 'queued']); // resumed at the step archive cut
  });

  it('restore resumes each round whose research archive cut; a round already done is left alone', async () => {
    const f = fakes(() => 'hold');
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    const cut = db().insert(rounds).values({ jobId: A, n: 1, kind: 'tech' }).returning().get().id;
    const done = db().insert(rounds).values({ jobId: A, n: 2, kind: 'tech' }).returning().get().id;
    db().insert(runs).values({ jobId: A, kind: 'round', roundId: done, state: 'done', attempts: 1, createdAt: new Date() }).run();
    s.pipe.enqueue(A, 'round', cut);
    s.svc.patch(A, { archived: true });
    await flush();
    s.svc.patch(A, { archived: false });
    await flush();
    expect(runsOf(A, 'round').map((r) => [r.roundId, r.state])).toEqual([[done, 'done'], [cut, 'superseded'], [cut, 'queued']]);
  });

  it('restore resumes the cut step, so a later re-score is not stuck behind a superseded prerequisite', async () => {
    let hold = false;
    const f = fakes((r) => (hold && r.kind === 'research' ? 'hold' : 'ok'));
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    s.start();
    await flush();
    expect([statusOf(A), statusOf(B)]).toEqual(['ingested', 'ingested']);
    hold = true;
    s.svc.run(A, 'research'); // a re-run research in flight...
    await flush();
    s.svc.patch(A, { archived: true }); // ...is cut by archive
    f.of(A, 'research').at(-1)!.reject(f.of(A, 'research').at(-1)!.signal.reason);
    await flush();
    hold = false;
    s.svc.patch(A, { archived: false });
    s.svc.run(A, 'score');
    s.svc.run(B, 'score');
    await flush();
    expect(runsOf(A, 'research').at(-1)).toMatchObject({ state: 'done' });
    expect(runsOf(A, 'score').at(-1)).toMatchObject({ state: 'done' });
    expect(runsOf(B, 'score').at(-1)).toMatchObject({ state: 'done' });
    expect([...runsOf(A), ...runsOf(B)].filter((r) => r.state === 'queued' || r.state === 'running')).toEqual([]);
  });
});

describe('AI work on an archived job (item 152)', () => {
  it('a failed research is not retried while archived; after Restore it is, and finishes', async () => {
    let A = 0, broken = true;
    const f = fakes((r) => (broken && r.jobId === A && r.kind === 'research' ? err('unknown') : 'ok'));
    const s = system(f);
    const [a, B] = mkJobs(s.svc, 2);
    A = a;
    s.start();
    await flush();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'failed' }]);
    broken = false;
    s.svc.patch(A, { archived: true });
    expect(() => s.svc.run(A, 'research')).toThrow('Restore the job first');
    await flush();
    expect(runsOf(A, 'research')).toHaveLength(1);
    s.svc.patch(A, { archived: false });
    s.svc.run(A, 'research');
    await flush();
    expect(runsOf(A, 'research').map((r) => r.state)).toEqual(['failed', 'done']);
    expect([statusOf(A), statusOf(B)]).toEqual(['ingested', 'ingested']);
  });
});

describe('quick check (screen)', () => {
  const MISFIT = { screen: { obviousMisfit: true, reason: 'Sales role.' } };
  const kinds = (id: number) => runsOf(id).map((r) => `${r.kind}:${r.state}`);

  it('not a misfit: read, screen, research, score in that order, and the job is ingested', async () => {
    const f = fakes();
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(kinds(A)).toEqual(['read:done', 'match:done', 'screen:done', 'research:done', 'score:done']);
    expect(statusOf(A)).toBe('ingested');
    expect(s.svc.list().jobs[0].researchSkipped).toBeNull();
  });

  it('an obvious misfit skips research: read, screen, score; the job is ingested and says why', async () => {
    const f = fakes(undefined, MISFIT);
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(kinds(A)).toEqual(['read:done', 'match:done', 'screen:done', 'score:done']);
    expect(f.of(A, 'research')).toHaveLength(0);
    expect(statusOf(A)).toBe('ingested');
    expect(s.svc.list().jobs[0]).toMatchObject({ researchSkipped: { reason: 'Sales role.' }, score: 7 });
    expect(s.svc.list().jobs[0].progress).toBeUndefined();
  });

  it('a screen with no verdict (empty profile, or a failure it swallowed) carries on to research', async () => {
    const f = fakes(undefined, { screen: null });
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(kinds(A)).toEqual(['read:done', 'match:done', 'screen:done', 'research:done', 'score:done']);
  });

  it('the screen is claimed with a profile snapshot, as the score is', async () => {
    db().update(profile).set({ version: 3, resumeText: 'cv' }).run();
    const f = fakes();
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(f.of(A, 'screen')[0].profile).toMatchObject({ version: 3, resumeText: 'cv' });
    expect(f.of(A, 'research')[0].profile).toBeUndefined();
  });

  it('"Research now" after a skip runs research, then re-scores; the skip note goes', async () => {
    const f = fakes(undefined, MISFIT);
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.svc.run(A, 'research');
    await flush();
    expect(kinds(A)).toEqual(['read:done', 'match:done', 'screen:done', 'score:done', 'research:done', 'score:done']);
    expect(s.svc.list().jobs[0].researchSkipped).toBeNull();
  });

  it('an older failed research does not block the score of a job whose re-read was then skipped', async () => {
    let failResearch = true;
    let misfit = false;
    const f = fakes((r) => (r.kind === 'research' && failResearch ? err('unknown', 'boom') : 'ok'));
    f.handlers.screen = (run, ctx) => (misfit ? Promise.resolve({ output: MISFIT.screen }) : f.handlers.read(run, ctx));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'failed' }]);
    expect(s.svc.list().jobs[0].error?.run).toBe('research');
    failResearch = false;
    misfit = true;
    s.svc.run(A, 'read');
    await flush();
    expect(runsOf(A, 'score').at(-1)).toMatchObject({ state: 'done' });
    expect(runsOf(A).filter((r) => r.errorKind === 'blocked')).toEqual([]);
    expect(s.svc.list().jobs[0]).toMatchObject({ researchSkipped: { reason: 'Sales role.' } });
    expect(s.svc.list().jobs[0].error).toBeUndefined(); // the old research failure belongs to a step that was skipped
    expect(statusOf(A)).toBe('ingested');
  });

  it('a re-read supersedes a queued or running screen; research re-run proceeds regardless of the screen', async () => {
    const f = fakes((r) => (r.kind === 'screen' ? 'hold' : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(runsOf(A, 'screen')).toMatchObject([{ state: 'running' }]);
    s.svc.run(A, 'research'); // the user does not wait for the check
    await flush();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'done' }]);
    expect(runsOf(A, 'score')).toMatchObject([{ state: 'done' }]);
    expect(runsOf(A, 'screen')).toMatchObject([{ state: 'running' }]);
    s.svc.run(A, 'read');
    expect(runsOf(A, 'screen')[0].state).toBe('superseded'); // by the re-read itself, before it runs
    await flush();
    expect(f.of(A, 'screen')[0].signal.aborted).toBe(true);
  });

  it('a screen that finishes after the user already asked for research starts no second research', async () => {
    const f = fakes((r) => (r.kind === 'screen' ? 'hold' : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.svc.run(A, 'research');
    await flush();
    f.of(A, 'screen')[0].resolve();
    await flush();
    expect(runsOf(A, 'research')).toHaveLength(1);
    expect(runsOf(A, 'score')).toHaveLength(1);
    expect(kinds(A).filter((k) => k.endsWith('queued') || k.endsWith('running'))).toEqual([]);
  });

  it('a research asked for while the read runs is not cancelled when the screen is queued after it', async () => {
    let holdRead = true;
    const f = fakes((r) => (r.kind === 'read' && holdRead ? 'hold' : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.svc.run(A, 'research');
    holdRead = false;
    f.of(A, 'read')[0].resolve();
    await flush();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'done' }]);
    expect(runsOf(A, 'score').map((r) => r.state)).toEqual(['done']);
  });

  it('progress shows step 2 of 4, "Quick check", while the screen runs', async () => {
    const f = fakes((r) => (r.kind === 'screen' ? 'hold' : 'ok'));
    const s = system(f);
    mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(s.svc.list().jobs[0].progress).toEqual({ step: 2, label: 'Quick check' });
  });

  it('archive during the screen, then restore: the screen runs again and the chain carries on', async () => {
    let hold = true;
    const f = fakes((r) => (r.kind === 'screen' && hold ? 'hold' : 'ok'));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.svc.patch(A, { archived: true });
    f.of(A, 'screen')[0].reject(f.of(A, 'screen')[0].signal.reason);
    await flush();
    hold = false;
    s.svc.patch(A, { archived: false });
    await flush();
    expect(kinds(A)).toEqual(['read:done', 'match:done', 'screen:superseded', 'screen:done', 'research:done', 'score:done']);
  });

  it('restore of a skipped job never runs the research an earlier re-read superseded', async () => {
    let holdResearch = true;
    let misfit = false;
    const f = fakes((r) => (r.kind === 'research' && holdResearch ? 'hold' : 'ok'));
    f.handlers.screen = (run, ctx) => (misfit ? Promise.resolve({ output: MISFIT.screen }) : f.handlers.read(run, ctx));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    misfit = true;
    s.svc.run(A, 'read'); // supersedes the held research; the new screen skips research
    f.of(A, 'research')[0].reject(f.of(A, 'research')[0].signal.reason);
    holdResearch = false;
    await flush();
    expect(runsOf(A, 'research')).toMatchObject([{ state: 'superseded' }]);
    expect(runsOf(A, 'score').at(-1)).toMatchObject({ state: 'done' });
    s.svc.patch(A, { archived: true });
    s.svc.patch(A, { archived: false });
    await flush();
    expect(runsOf(A, 'research')).toHaveLength(1);
    expect(kinds(A).filter((k) => k.endsWith('queued') || k.endsWith('running'))).toEqual([]);
  });
});

describe('AI timeout message', () => {
  it('an AiTimeout of 10 minutes is stored and shown as "Timed out after 10 minutes."', async () => {
    const f = fakes((r) => (r.kind === 'read' ? new AiTimeout(600_000) : 'ok'));
    const s = system(f, { classify: () => 'ai_timeout' });
    mkJobs(s.svc, 1);
    s.start();
    await flush();
    expect(s.svc.list().jobs[0].error?.message).toBe('Timed out after 10 minutes.');
  });
});

describe('R2 list() pause flag and waiting labels', () => {
  const li = (svc: JobsService) => svc.create(['https://www.linkedin.com/jobs/view/555/'], false).created[0].id;
  const summary = (s: ReturnType<typeof system>, id: number) => s.svc.list().jobs.find((j) => j.id === id);

  it('Claude paused -> aiPaused reported, queued runs say "Waiting: Claude paused"; a running run has no label', async () => {
    let A = 0;
    const f = fakes((r) => (r.jobId === A ? 'hold' : 'ok'));
    const s = system(f);
    [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.pipe.pauseAi('ai_quota', 'limit hit');
    const [B] = mkJobs(s.svc, 1);
    await flush();
    const l = s.svc.list();
    expect(l.aiPaused).toEqual({ kind: 'ai_quota', message: 'limit hit' });
    expect(summary(s, B)?.progress).toEqual({ step: 1, label: 'Reading the post', waiting: copy.waiting.claudePaused });
    expect(summary(s, A)?.progress).toEqual({ step: 1, label: 'Reading the post' });
  });

  it('gap elapsed but another lane run holds the lane -> "Waiting for the LinkedIn browser"', async () => {
    let L1 = 0;
    const f = fakes((r) => (r.jobId === L1 ? 'hold' : 'ok'));
    const s = system(f); // open lane: gap long elapsed
    mkJobs(s.svc, 1); // boot probe on a throwaway job, so probe mode does not mask the lane
    s.start();
    await flush();
    const [a, b] = s.svc.create(['https://www.linkedin.com/jobs/view/1/', 'https://www.linkedin.com/jobs/view/2/'], false).created;
    L1 = a.id;
    await flush();
    expect(f.held().map((c) => c.run.jobId)).toEqual([L1]);
    expect(summary(s, b.id)?.progress?.waiting).toBe('Waiting for the LinkedIn browser');
    expect(summary(s, L1)?.progress?.waiting).toBeUndefined(); // the holder is running, not waiting
    const [H] = mkJobs(s.svc, 1); // a non-LinkedIn run never gets a LinkedIn label
    expect(summary(s, H)?.progress?.waiting).toBe(copy.waiting.queued.read);
  });

  it('gap elapsed and lane free, queued for another reason (probe in flight) -> no LinkedIn label', async () => {
    const f = fakes(() => 'hold');
    const s = system(f); // open lane
    mkJobs(s.svc, 1); // the boot probe, held: nothing else is claimed
    s.start();
    await flush();
    const L = li(s.svc);
    await flush();
    expect(f.held()).toHaveLength(1);
    expect(summary(s, L)?.progress).toEqual({ step: 1, label: 'Reading the post', waiting: copy.waiting.queued.read });
  });

  it('an outside holder (the import) also shows the lane-busy label; pacing still wins while the gap runs', async () => {
    const f = fakes();
    const lane = new LinkedinLane(() => Date.now(), () => 0);
    const s = system(f, { gate: lane });
    const L = li(s.svc);
    lane.hold();
    expect(summary(s, L)?.progress?.waiting).toBe(copy.waiting.linkedinPacing(1)); // boot gap not elapsed yet
    const open = openLane();
    const s2 = system(f, { gate: open });
    open.hold();
    expect(s2.svc.list().jobs.find((j) => j.id === L)?.progress?.waiting).toBe('Waiting for the LinkedIn browser');
  });

  it.each([[0, 1], [0.5, 1], [1, 2]])('pacing gap fraction %s -> "about %s min" (rounded up)', async (r, min) => {
    const f = fakes();
    const s = system(f, { gate: new LinkedinLane(() => Date.now(), () => r) });
    const L = li(s.svc);
    s.start();
    await flush();
    expect(summary(s, L)?.progress?.waiting).toBe(copy.waiting.linkedinPacing(min));
  });
});

describe('defaultClassify', () => {
  it('maps a valid kind; everything else is unknown', () => {
    expect(defaultClassify(err('ai_auth'))).toBe('ai_auth');
    expect(defaultClassify(new Superseded())).toBe('unknown');
    expect(defaultClassify(err('made_up'))).toBe('unknown');
    expect(defaultClassify({ kind: 3 })).toBe('unknown');
    expect(defaultClassify(new Error('x'))).toBe('unknown');
    expect(defaultClassify(null)).toBe('unknown');
    expect(defaultClassify('ai_auth')).toBe('unknown');
  });
});

describe('same role on two sites', () => {
  const kinds = (id: number) => runsOf(id).map((r) => `${r.kind}:${r.state}`);
  const FULL = ['read:done', 'match:done', 'screen:done', 'research:done', 'score:done'];
  const flagOf = (id: number) => db().select().from(jobs).where(eq(jobs.id, id)).get();
  /** Two jobs whose posts name one role in different spellings; `roles` sets any job's post by id. */
  function twoSites(plan?: (run: RunRow, nth: number) => Behaviour) {
    const roles: Record<number, object> = {};
    const f = fakes(plan, {}, (r) => ({ ...postOf(r), ...roles[r.jobId] }));
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    roles[A] = { companyName: 'Acme, Inc.', positionTitle: 'Senior Engineer' };
    roles[B] = { companyName: 'ACME inc', positionTitle: '  senior   engineer!' };
    return { f, s, A, B, roles };
  }

  it('the newer job is flagged when its read finishes and stops there (no quick check, research or score); the older job carries on', async () => {
    const { f, s, A, B } = twoSites();
    s.start();
    await flush();
    expect(kinds(A)).toEqual(FULL);
    expect(kinds(B)).toEqual(['read:done', 'match:done']);
    expect([...f.of(B, 'screen'), ...f.of(B, 'research'), ...f.of(B, 'score')]).toEqual([]);
    const b = s.svc.list().jobs.find((j) => j.id === B);
    expect(b).toMatchObject({ status: 'initialized', score: null, duplicateOf: { id: A, company: 'Acme, Inc.', title: 'Senior Engineer' } });
    expect(b?.progress).toBeUndefined();
    expect(b?.error).toBeUndefined();
    expect(s.svc.detail(B).duplicateOf).toEqual({ id: A, company: 'Acme, Inc.', companySource: 'post', via: [], url: s.svc.detail(A).url, status: 'ingested', archived: false, title: 'Senior Engineer', history: expect.any(Array) });
    expect(s.svc.detail(A).duplicateOf).toBeNull();
    expect(flagOf(B)?.duplicateOf).toBe(A);
    // Survives a restart: the flag is stored, and the boot rule finds nothing to resume.
    s.pipe.stop();
    const again = system(f);
    again.start();
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done']);
    expect(again.svc.detail(B).duplicateOf?.id).toBe(A);
  });

  it('a quick check that failed before a re-read flagged the job shows no error or Retry beside the note; before the flag it does', async () => {
    let B = 0;
    const t = twoSites((r) => (r.jobId === B && r.kind === 'screen' ? err('unknown', 'boom') : 'ok'));
    B = t.B;
    t.roles[B] = { companyName: 'Acme', positionTitle: 'Office Manager' };
    t.s.start();
    await flush();
    expect(runsOf(B, 'screen').at(-1)).toMatchObject({ state: 'failed' });
    expect(t.s.svc.detail(B)).toMatchObject({ duplicateOf: null, error: { run: 'screen' } });
    expect(t.s.svc.list().jobs.find((j) => j.id === B)?.error).toMatchObject({ run: 'screen' });
    t.roles[B] = { companyName: 'ACME inc', positionTitle: 'Senior Engineer' };
    t.s.svc.run(B, 'read');
    await flush();
    expect(runsOf(B, 'screen').at(-1)).toMatchObject({ state: 'failed' });
    const b = t.s.svc.list().jobs.find((j) => j.id === B);
    expect(b?.duplicateOf?.id).toBe(t.A);
    expect(b?.error).toBeUndefined();
    expect(t.s.svc.detail(B).error).toBeUndefined();
  });

  it('Re-score on a flagged copy fails blocked at once instead of waiting forever for a research that never ran', async () => {
    const { f, s, B } = twoSites();
    s.start();
    await flush();
    s.svc.run(B, 'score');
    await flush();
    expect(runsOf(B, 'score')).toMatchObject([{ state: 'failed', errorKind: 'blocked' }]);
    expect(f.of(B, 'score')).toEqual([]);
    expect(s.svc.detail(B).progress).toBeUndefined();
  });

  it('"Not a duplicate" clears the flag, remembers the pair, and runs the copy check, quick check, research and score', async () => {
    const { s, A, B } = twoSites();
    s.start();
    await flush();
    s.svc.notDuplicate(B);
    await flush();
    expect(kinds(B)).toEqual(FULL);
    expect(statusOf(B)).toBe('ingested');
    expect(s.svc.detail(B).duplicateOf).toBeNull();
    expect(flagOf(B)).toMatchObject({ duplicateOf: null, notDuplicates: [A] });
    expect(() => s.svc.notDuplicate(B)).toThrow('not marked as a possible duplicate');
    expect(() => s.svc.notDuplicate(A)).toThrow('not marked as a possible duplicate');
  });

  it('a re-read of a flagged job flags it again and stops; after "Not a duplicate" a re-read does not flag the same pair', async () => {
    let holdB = false;
    let B = 0;
    const t = twoSites((r) => (holdB && r.jobId === B && r.kind === 'screen' ? 'hold' : 'ok'));
    B = t.B;
    const { f, s, A } = t;
    s.start();
    await flush();
    s.svc.run(B, 'read');
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done', 'read:done', 'match:done']);
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
    holdB = true;
    s.svc.notDuplicate(B);
    await flush();
    expect(statusOf(B)).toBe('initialized'); // its quick check is held, so the re-read below comes before the job is on the board
    holdB = false;
    s.svc.run(B, 'read');
    const held = f.of(B, 'screen')[0];
    await flush();
    held.reject(held.signal.reason);
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done', 'read:done', 'match:done', 'screen:superseded', 'read:done', 'match:done', 'screen:done', 'research:done', 'score:done']);
    expect(s.svc.detail(B).duplicateOf).toBeNull();
  });

  it('every "Not a duplicate" is remembered: a job with two look-alikes, dismissed against each, is not flagged again by a re-read', async () => {
    let C = 0;
    const t = twoSites((r) => (r.jobId === C && r.kind === 'research' ? err('unknown') : 'ok')); // C's research fails: it stays off the board
    const { s, A, B, roles } = t;
    [C] = mkJobs(s.svc, 1);
    roles[C] = { companyName: 'Acme Inc', positionTitle: 'Senior Engineer' };
    s.start();
    await flush();
    expect([s.svc.detail(B).duplicateOf?.id, s.svc.detail(C).duplicateOf?.id]).toEqual([A, A]);
    s.svc.notDuplicate(C);
    await flush();
    s.svc.run(C, 'read');
    await flush();
    expect(s.svc.detail(C).duplicateOf?.id).toBe(B); // A is dismissed; B, flagged as A's copy, still looks like the same role
    s.svc.notDuplicate(C);
    await flush();
    expect(statusOf(C)).toBe('initialized');
    s.svc.run(C, 'read');
    await flush();
    expect(s.svc.detail(C).duplicateOf).toBeNull();
    expect(flagOf(C)).toMatchObject({ duplicateOf: null, notDuplicates: [A, B] });
  });

  it('a copy stays flagged when its original moves to Done', async () => {
    const { s, A, B } = twoSites();
    s.start();
    await flush();
    s.svc.setStatus(A, 'done', 'system', { outcome: 'Abandoned', note: 'auto-dismissed' });
    await flush();
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
    expect(kinds(B)).toEqual(['read:done', 'match:done']);
    expect(statusOf(B)).toBe('initialized');
  });

  it('a copy read after its original went to Done is flagged', async () => {
    let B = 0;
    const t = twoSites((r) => (r.jobId === B && r.kind === 'read' ? 'hold' : 'ok'));
    B = t.B;
    const { f, s, A } = t;
    s.start();
    await flush();
    s.svc.setStatus(A, 'done', 'user', { outcome: 'Rejected' });
    f.of(B, 'read')[0].resolve();
    await flush();
    expect(flagOf(B)?.duplicateOf).toBe(A);
    expect(kinds(B)).toEqual(['read:done', 'match:done']);
  });

  it('the dismissal holds either way round: a re-read of the older job does not flag it as a copy of the newer one', async () => {
    let A = 0;
    const t = twoSites((r) => (r.jobId === A && r.kind === 'score' ? err('needs_login') : 'ok')); // A's score fails, so A stays off the board
    A = t.A;
    const { f, s, B } = t;
    s.start();
    await flush();
    expect(statusOf(A)).toBe('initialized');
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
    s.svc.run(A, 'read'); // the older job is never flagged as a copy of the job flagged as its copy
    await flush();
    expect(s.svc.detail(A).duplicateOf).toBeNull();
    expect(f.of(A, 'screen')).toHaveLength(2);
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
    s.svc.notDuplicate(B);
    await flush();
    expect(statusOf(B)).toBe('ingested');
    s.svc.run(A, 'read');
    await flush();
    expect(s.svc.detail(A).duplicateOf).toBeNull();
    expect(f.of(A, 'screen')).toHaveLength(3);
  });

  it('a re-read of a flagged job that now names another role clears the stored flag and carries on', async () => {
    const { s, B, roles } = twoSites();
    s.start();
    await flush();
    roles[B] = { companyName: 'Other', positionTitle: 'Engineer' };
    s.svc.run(B, 'read');
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done', ...FULL]);
    expect(flagOf(B)?.duplicateOf).toBeNull();
  });

  it('a job already on the board is never flagged by a re-read; its chain carries on', async () => {
    const { f, s, A, B, roles } = twoSites();
    roles[B] = { companyName: 'Other', positionTitle: 'Engineer' };
    s.start();
    await flush();
    expect([statusOf(A), statusOf(B)]).toEqual(['ingested', 'ingested']);
    roles[B] = roles[A];
    s.svc.run(B, 'read');
    await flush();
    expect(s.svc.detail(B).duplicateOf).toBeNull();
    expect(f.of(B, 'score')).toHaveLength(2);
  });

  it('no match when the company or the title is empty, even if the other field matches', async () => {
    const roles: Record<number, object> = {};
    const f = fakes(undefined, {}, (r) => ({ ...postOf(r), ...roles[r.jobId] }));
    const s = system(f);
    const ids = mkJobs(s.svc, 4);
    roles[ids[0]] = roles[ids[1]] = { companyName: '', positionTitle: 'Engineer' };
    roles[ids[2]] = roles[ids[3]] = { companyName: 'Acme', positionTitle: ' -- ' };
    s.start();
    await flush();
    for (const id of ids) {
      expect(kinds(id)).toEqual(FULL);
      expect(flagOf(id)?.duplicateOf).toBeNull();
    }
  });

  it('an archived job is matched', async () => {
    const { s, A, B } = twoSites();
    s.svc.patch(B, { archived: true }); // B waits; A reads alone
    s.start();
    await flush();
    s.svc.patch(A, { archived: true });
    s.svc.patch(B, { archived: false });
    await flush();
    expect(kinds(B)).toEqual(['read:superseded', 'read:done', 'match:done']);
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
  });

  it('the flag shows whatever the other job\'s status; a missing job shows none', async () => {
    const { s, A, B } = twoSites();
    s.start();
    await flush();
    db().update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, A)).run();
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
    db().update(jobs).set({ archivedAt: null }).where(eq(jobs.id, A)).run();
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
    db().update(jobs).set({ duplicateOf: 999 }).where(eq(jobs.id, B)).run();
    expect(s.svc.detail(B).duplicateOf).toBeNull();
  });

  it('archiving the older job leaves the copy flagged', async () => {
    const { s, A, B } = twoSites();
    s.start();
    await flush();
    s.svc.patch(A, { archived: true });
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done']);
    expect(statusOf(B)).toBe('initialized');
    s.svc.patch(A, { archived: false });
    await flush();
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
    s.svc.patch(A, { archived: true });
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done']);
  });

  it('a flagged job archived and restored stays flagged, and stays flagged and idle after the older job is archived meanwhile', async () => {
    const { s, A, B } = twoSites();
    s.start();
    await flush();
    s.svc.patch(B, { archived: true });
    s.svc.patch(B, { archived: false });
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done']);
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
    s.svc.patch(B, { archived: true });
    s.svc.patch(A, { archived: true });
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done']); // an archived job never runs
    expect(() => s.svc.notDuplicate(B)).toThrow('Restore');
    s.svc.patch(B, { archived: false });
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done']);
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
  });

  it('auto-dismiss leaves a flagged job alone: it has no score', async () => {
    db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 5, resumeText: 'cv' }).run();
    const { s, A, B } = twoSites();
    s.start();
    await flush();
    expect(statusOf(A)).toBe('ingested'); // 7 is over the line
    expect(s.svc.dismissBelowLine(5)).toEqual({ moved: 0 });
    expect(statusOf(B)).toBe('initialized');
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
  });

  it('an original auto-dismissed to Done keeps its copy flagged and unscored', async () => {
    db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 10, resumeText: 'cv' }).run();
    putList(handle, { mode: 'off' }); // no skills worker runs here: with it on, the decision would wait for a match
    const { s, A, B } = twoSites();
    s.start();
    await flush();
    expect(statusOf(A)).toBe('done'); // 7 is under the line
    expect(kinds(B)).toEqual(['read:done', 'match:done']);
    expect(statusOf(B)).toBe('initialized');
    expect(s.svc.detail(B).duplicateOf?.id).toBe(A);
  });

  it('a read matching a Done/Rejected job is flagged and stops; so is one matching an archived job', async () => {
    let C = 0;
    const t = twoSites((r) => (r.jobId === t.B && r.kind === 'read' ? 'hold' : r.jobId === C && r.kind === 'read' ? 'hold' : 'ok'));
    const { f, s, A, B, roles } = t;
    [C] = mkJobs(s.svc, 1);
    roles[C] = roles[A];
    s.start();
    await flush();
    s.svc.setStatus(A, 'done', 'user', { outcome: 'Rejected' });
    f.of(B, 'read')[0].resolve();
    await flush();
    expect([flagOf(B)?.duplicateOf, kinds(B)]).toEqual([A, ['read:done', 'match:done']]);
    s.svc.patch(A, { archived: true });
    f.of(C, 'read')[0].resolve();
    await flush();
    expect(flagOf(C)?.duplicateOf).toBe(A);
    expect(kinds(C)).toEqual(['read:done', 'match:done']);
  });

  it('a copy is never released when its original goes Done or archived', async () => {
    const { s, A, B } = twoSites();
    s.start();
    await flush();
    s.svc.setStatus(A, 'done', 'user', { outcome: 'Rejected' });
    s.svc.patch(A, { archived: true });
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done']);
    expect([statusOf(B), flagOf(B)?.duplicateOf, s.svc.detail(B).duplicateOf?.id]).toEqual(['initialized', A, A]);
  });

  it('the flag names the job with applied history first, else the oldest', async () => {
    let C = 0;
    const t = twoSites((r) => (r.jobId === C && r.kind === 'read' ? 'hold' : 'ok'));
    const { f, s, A, B, roles } = t;
    [C] = mkJobs(s.svc, 1);
    roles[C] = roles[A];
    s.start();
    await flush();
    s.svc.setStatus(A, 'done', 'user', { outcome: 'Abandoned' });
    s.svc.notDuplicate(B); // B flagged vs A at its read: carry it on, then apply
    await flush();
    s.svc.setStatus(B, 'applied', 'user');
    f.of(C, 'read')[0].resolve();
    await flush();
    expect(flagOf(C)?.duplicateOf).toBe(B);
  });

  it('JobRef.history: the other job shows its applied and done entries (the done one with its current outcome)', async () => {
    const { s, A, B } = twoSites();
    s.start();
    await flush();
    s.svc.setStatus(A, 'applied', 'user');
    s.svc.setStatus(A, 'done', 'user', { outcome: 'Rejected' });
    const h = s.svc.detail(B).duplicateOf?.history;
    expect(h?.map((x) => [x.kind, x.outcome])).toEqual([['applied', undefined], ['done', 'Rejected']]);
  });
});

describe('the match step', () => {
  /** twoSites with a scripted match output per run: A and B are one role; a test that sets B's title gets two titles. */
  function twoSitesM(match: (run: RunRow) => unknown, plan?: (run: RunRow, nth: number) => Behaviour) {
    const roles: Record<number, object> = {};
    const f = fakes(plan, {}, (r) => ({ ...postOf(r), ...roles[r.jobId] }), match);
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    roles[A] = { companyName: 'Acme, Inc.', positionTitle: 'Senior Engineer' };
    roles[B] = { companyName: 'ACME inc', positionTitle: '  senior   engineer!' };
    return { f, s, A, B, roles };
  }
  const kinds = (id: number) => runsOf(id).map((r) => `${r.kind}:${r.state}`);
  const flagOf = (id: number) => db().select().from(jobs).where(eq(jobs.id, id)).get();

  it('same flags and stops; different, or a judge error, carries on to the screen', async () => {
    let verdict: unknown = null;
    const t = twoSitesM((r) => (r.jobId === t.B ? verdict : OUT.match)); // A is never judged a copy of itself
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' }; // same company, another title: no exact flag
    verdict = { copyOf: t.A, checked: [t.A], failed: false };
    t.s.start();
    await flush();
    expect([flagOf(t.B)?.duplicateOf, kinds(t.B)]).toEqual([t.A, ['read:done', 'match:done']]);
    for (const o of [{ copyOf: null, checked: [t.A], failed: false }, { copyOf: null, checked: [], failed: true }]) {
      verdict = o;
      db().update(jobs).set({ duplicateOf: null }).where(eq(jobs.id, t.B)).run();
      t.s.svc.run(t.B, 'read');
      await flush();
      expect(kinds(t.B).slice(-5)).toEqual(['read:done', 'match:done', 'screen:done', 'research:done', 'score:done']);
    }
  });

  it('two mutual copies judged at once: exactly one is flagged, the other carries on to the screen', async () => {
    const held: (() => void)[] = [];
    const t = twoSitesM((r) => new Promise((res) => held.push(() => res({ copyOf: r.jobId === t.A ? t.B : t.A, checked: [], failed: false }))));
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    expect(held).toHaveLength(2);
    held.forEach((h) => h());
    await flush();
    const flags = [flagOf(t.A)?.duplicateOf, flagOf(t.B)?.duplicateOf].filter((x) => x != null);
    expect(flags).toHaveLength(1);
    const free = flagOf(t.A)?.duplicateOf == null ? t.A : t.B;
    expect(runsOf(free, 'screen')).toHaveLength(1);
  });

  // The guards of the flag write (each its own arm, the other copy being judged alone so only its own cause fails).
  it('reverse edge: a verdict naming a job already flagged a copy of this one writes no flag and carries on', async () => {
    let release: () => void = () => undefined;
    const t = twoSitesM((r) => (r.jobId === t.B ? new Promise((res) => (release = () => res({ copyOf: t.A, checked: [t.A], failed: false }))) : OUT.match));
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    db().update(jobs).set({ duplicateOf: t.B }).where(eq(jobs.id, t.A)).run(); // A was flagged a copy of B while B's judge was out
    release();
    await flush();
    expect(flagOf(t.B)?.duplicateOf).toBeNull();
    expect(runsOf(t.B, 'screen')).toHaveLength(1);
  });

  it('a job flagged while its judge ran with a job the pass did not list: the flag moves to the look it found, still stopped', async () => {
    let release: () => void = () => undefined;
    const t = twoSitesM((r) => (r.jobId === t.B ? new Promise((res) => (release = () => res({ copyOf: t.A, checked: [t.A], failed: false }))) : OUT.match));
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    const [C] = mkJobs(t.s.svc, 1);
    t.s.start();
    await flush();
    db().update(jobs).set({ duplicateOf: C }).where(eq(jobs.id, t.B)).run(); // B's judge is still out
    release();
    await flush();
    expect(flagOf(t.B)?.duplicateOf).toBe(t.A);
    expect(runsOf(t.B, 'screen')).toHaveLength(0);
  });

  it('a Check again match on an ingested job (same or different) queues nothing', async () => {
    let matchOut: unknown = OUT.match;
    const t = twoSitesM(() => matchOut);
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    expect(statusOf(t.B)).toBe('ingested');
    for (const o of [{ copyOf: null, checked: [t.A], failed: false }, { copyOf: t.A, checked: [t.A], failed: false }]) {
      matchOut = o;
      t.s.svc.run(t.B, 'match');
      await flush();
      expect(runsOf(t.B).filter((r) => r.state === 'queued' || r.state === 'running')).toEqual([]);
      expect(runsOf(t.B, 'screen')).toHaveLength(1);
    }
  });

  it('a Check again that flags an Inbox job with no screen since the read queues no screen', async () => {
    let matchOut: unknown = OUT.match;
    const t = twoSitesM(() => matchOut);
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' }; // another title: no exact flag
    t.s.start();
    await flush();
    expect(statusOf(t.B)).toBe('ingested');
    db().update(runs).set({ state: 'superseded' }).where(and(eq(runs.jobId, t.B), eq(runs.kind, 'screen'))).run(); // its screen was cut: none since the read
    matchOut = { copyOf: t.A, checked: [t.A], failed: false };
    t.s.svc.run(t.B, 'match'); // Check again says same
    await flush();
    expect(flagOf(t.B)?.duplicateOf).toBe(t.A);
    expect(runsOf(t.B, 'screen').map((r) => r.state)).toEqual(['superseded']); // no new screen queued
    expect(runsOf(t.B).filter((r) => r.state === 'queued' || r.state === 'running')).toEqual([]);
  });

  // a re-read once cleared the flag the judge set, so a failing judge afterwards left a copy of an applied job unblocked.
  describe('a re-read keeps the flag the judge set', () => {
    const flagged = async (before?: unknown) => {
      let matchOut: unknown = OUT.match;
      const t = twoSitesM(() => matchOut);
      t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' }; // another title: no exact flag
      t.s.start();
      await flush();
      t.s.svc.setStatus(t.A, 'applied', 'user');
      if (before !== undefined) { matchOut = before; t.s.svc.run(t.B, 'match'); await flush(); } // an older judgement, before the flag
      matchOut = { copyOf: t.A, checked: [t.A], failed: false };
      t.s.svc.run(t.B, 'match'); // Check again flags the Inbox job B
      await flush();
      expect(t.s.svc.detail(t.B)).toMatchObject({ copyBlock: true, duplicateOf: { id: t.A } });
      matchOut = { copyOf: null, checked: [], failed: true }; // the judge fails on the re-read
      return Object.assign(t, { judge: (v: unknown) => { matchOut = v; } });
    };
    const reread = async (t: Awaited<ReturnType<typeof flagged>>, n: number) => {
      for (let i = 0; i < n; i++) { t.s.svc.run(t.B, 'read'); await flush(); }
    };
    /** Re-reads B with its match held: the flag the read step left, and how to end that match. */
    const atTheRead = async (t: Awaited<ReturnType<typeof flagged>>, verdict: unknown) => {
      let release: () => void = () => undefined;
      t.judge(new Promise((res) => (release = () => res(verdict))));
      await reread(t, 1);
      return { kept: flagOf(t.B)?.duplicateOf, end: async () => { release(); await flush(); return flagOf(t.B)?.duplicateOf; } };
    };
    // a re-read once cleared the flag the judge set, so a failing judge afterwards left a copy of an applied job unblocked.
    it('three re-reads in a row with a judge that failed keep the flag and the block', async () => {
      const t = await flagged();
      t.judge({ copyOf: null, checked: [t.A], failed: true });
      await reread(t, 3);
      expect(flagOf(t.B)?.duplicateOf).toBe(t.A);
      expect(t.s.svc.detail(t.B)).toMatchObject({ copyBlock: true, duplicateOf: { id: t.A } });
    });
    // The read step keeps the judge's flag, and on an Inbox job the match that follows never clears it (only a waiting copy's flag
    // follows the looks). The next re-read clears it when that match checked the job and did not say same.
    it.each([
      ['said same', (A: number) => ({ copyOf: A, checked: [A], failed: false }), true],
      ['said different', (A: number) => ({ copyOf: null, checked: [A], failed: false }), false],
      ['failed on it', (A: number) => ({ copyOf: null, checked: [A], failed: true }), true],
      ['did not list it', () => ({ copyOf: null, checked: [], failed: false }), true],
    ])('a judge that %s: the flag stays when its match ends; the next re-read decides', async (_n, verdict, keeps) => {
      const t = await flagged();
      const re = await atTheRead(t, verdict(t.A));
      expect([re.kept, await re.end()]).toEqual([t.A, t.A]);
      expect((await atTheRead(t, verdict(t.A))).kept).toBe(keeps ? t.A : null);
    });
    it('an older "different" from before the flag does not clear it at the read', async () => {
      const t = await flagged({ copyOf: null, checked: [1], failed: false });
      expect((await atTheRead(t, OUT.match)).kept).toBe(t.A);
    });
    it('a stopped copy (initialized) re-read stays flagged and stopped: no screen, not in the Inbox', async () => {
      const t = await flagged();
      db().update(jobs).set({ status: 'initialized' }).where(eq(jobs.id, t.B)).run();
      const [screens, matches] = [runsOf(t.B, 'screen').length, runsOf(t.B, 'match').length];
      t.s.svc.run(t.B, 'read');
      await flush();
      expect([flagOf(t.B)?.duplicateOf, statusOf(t.B), runsOf(t.B, 'screen').length, runsOf(t.B, 'match').length]).toEqual([t.A, 'initialized', screens, matches]); // a stopped copy spends no judge call
    });
    it('the exact check still replaces it: a re-read that now names another same-role job flags that one', async () => {
      const t = await flagged();
      const C = mkJobs(t.s.svc, 1)[0];
      t.roles[C] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      t.roles[t.B] = t.roles[C]; // the re-read names C's exact role
      t.s.svc.run(C, 'read');
      await flush();
      db().update(jobs).set({ duplicateOf: null }).where(eq(jobs.id, C)).run(); // C is a plain same-role job of B, not a flagged copy
      db().update(jobs).set({ status: 'initialized' }).where(eq(jobs.id, t.B)).run();
      t.s.svc.run(t.B, 'read');
      await flush();
      expect(flagOf(t.B)?.duplicateOf).toBe(C);
    });
  });

  it('Check again while the screen is live carries on from the screen: the live one is replaced (carrySteps)', async () => {
    let B = 0;
    const t = twoSitesM(() => ({ copyOf: null, checked: [], failed: false }), (r) => (r.jobId === B && r.kind === 'screen' ? 'hold' : 'ok'));
    B = t.B;
    t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    t.s.svc.run(B, 'match');
    await flush();
    expect(runsOf(B, 'screen').map((r) => r.state)).toEqual(['superseded', 'running']);
    for (const c of t.f.of(B, 'screen')) c.resolve();
    await flush();
    expect(statusOf(B)).toBe('ingested');
  });

  it('a Check again queued on an Inbox job, cut by archive and restored, runs once more and queues nothing', async () => {
    const t = twoSitesM(() => OUT.match);
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    expect(statusOf(t.B)).toBe('ingested');
    const screens = runsOf(t.B, 'screen').length;
    t.s.pipe.pauseAi('ai_quota', 'test');
    t.s.svc.run(t.B, 'match');
    t.s.svc.patch(t.B, { archived: true });
    t.s.svc.patch(t.B, { archived: false });
    t.s.pipe.resumeAi();
    await flush();
    expect(runsOf(t.B, 'match').map((r) => r.state)).toEqual(['done', 'superseded', 'done']);
    expect(runsOf(t.B).filter((r) => r.state === 'queued' || r.state === 'running')).toEqual([]);
    expect(runsOf(t.B, 'screen')).toHaveLength(screens);
    expect(statusOf(t.B)).toBe('ingested');
  });

  it('archive cuts a queued Check again and the live screen; restore re-queues match, and the screen still runs', async () => {
    let B = 0;
    let holdScreen = true;
    let verdict: unknown = { copyOf: null, checked: [], failed: true };
    const t = twoSitesM(() => verdict, (r) => (r.jobId === B && r.kind === 'screen' && holdScreen ? 'hold' : 'ok'));
    B = t.B;
    t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    expect(runsOf(B, 'screen').map((r) => r.state)).toEqual(['running']);
    t.s.pipe.pauseAi('ai_quota', 'test'); // the Check again below stays queued
    t.s.svc.run(B, 'match');
    t.s.svc.patch(B, { archived: true });
    const held = t.f.of(B, 'screen')[0];
    held.reject(held.signal.reason); // the cut screen's call settles, freeing its slot
    await flush();
    holdScreen = false;
    verdict = { copyOf: null, checked: [], failed: false };
    t.s.svc.patch(B, { archived: false });
    t.s.pipe.resumeAi();
    await flush();
    expect(runsOf(B, 'match').map((r) => r.state)).toEqual(['done', 'superseded', 'done']);
    expect(runsOf(B, 'screen').map((r) => r.state)).toEqual(['superseded', 'done']);
    expect(statusOf(B)).toBe('ingested');
  });

  it('the card names the judge: "Reading the post" on the first pass, "Checking for copies" on a Check again', async () => {
    const hold = true;
    let release: () => void = () => undefined;
    const t = twoSitesM((r) => (hold && r.jobId === t.B ? new Promise((res) => (release = () => res(OUT.match))) : OUT.match));
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    const progress = () => t.s.svc.list().jobs.find((j) => j.id === t.B)?.progress;
    expect(progress()).toEqual({ step: 1, label: 'Reading the post' });
    release();
    await flush();
    t.s.svc.run(t.B, 'match');
    await flush();
    expect(progress()).toEqual({ step: 1, label: 'Checking for copies' });
    release();
    await flush();
    expect(progress()).toBeUndefined();
  });

  it("a hand-added job's re-read skips the judge", async () => {
    const t = twoSitesM((r) => { if (r.jobId === t.B) throw new Error('judge must not run'); return OUT.match; });
    db().update(jobs).set({ byHand: true }).where(eq(jobs.id, t.B)).run();
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    expect(runsOf(t.B, 'match')).toEqual([]);
    expect(runsOf(t.B, 'screen')).toHaveLength(1);
  });

  it('a research the user started during the flagging match finishes after the flag and queues nothing', async () => {
    let B = 0;
    const held: (() => void)[] = [];
    const t = twoSitesM(
      (r) => (r.jobId === B ? new Promise((res) => held.push(() => res({ copyOf: t.A, checked: [t.A], failed: false }))) : OUT.match),
      (r) => (r.jobId === B && r.kind === 'research' ? 'hold' : 'ok'),
    );
    B = t.B;
    t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    t.s.svc.run(B, 'research'); // asked while the match runs
    await flush();
    held[0](); // the match flags B
    await flush();
    t.f.of(B, 'research')[0].resolve();
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:done', 'research:done']);
    expect(statusOf(B)).toBe('initialized');
  });

  it('a screen queued when Check again flags finishes and queues nothing', async () => {
    let B = 0;
    let verdict: unknown = { copyOf: null, checked: [], failed: true };
    const t = twoSitesM(() => verdict, (r) => (r.jobId === B && r.kind === 'screen' ? 'hold' : 'ok'));
    B = t.B;
    t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    verdict = { copyOf: t.A, checked: [t.A], failed: false };
    t.s.svc.run(B, 'match');
    await flush();
    t.f.of(B, 'screen')[0].resolve();
    await flush();
    expect(runsOf(B, 'research')).toEqual([]);
    expect(statusOf(B)).toBe('initialized');
  });

  it('a match finishing on a job its exact flag already stopped queues no screen', async () => {
    const verdict: unknown = { copyOf: null, checked: [], failed: false };
    const t = twoSitesM(() => verdict);
    t.s.start();
    await flush();
    expect([flagOf(t.B)?.duplicateOf, kinds(t.B)]).toEqual([t.A, ['read:done', 'match:done']]); // flagged at its read
    t.s.svc.run(t.B, 'match');
    await flush();
    expect(kinds(t.B)).toEqual(['read:done', 'match:done', 'match:done']);
    expect(statusOf(t.B)).toBe('initialized');
  });

  it('a Check again flag on an ingested job does not refuse its quick check or hide its failures (guards key on stoppedByFlag)', async () => {
    const t = twoSitesM((r) => (r.jobId === t.B ? { copyOf: t.A, checked: [t.A], failed: false } : OUT.match), (r) => (r.jobId === t.B && r.kind === 'screen' ? err('unknown', 'boom') : 'ok'));
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    db().update(jobs).set({ status: 'ingested' }).where(eq(jobs.id, t.B)).run(); // before its read: the flag lands on an Inbox job
    t.s.start();
    await flush();
    expect(flagOf(t.B)?.duplicateOf).toBe(t.A);
    expect(() => t.s.svc.run(t.B, 'screen')).not.toThrow();
    await flush();
    expect(runsOf(t.B, 'screen').at(-1)?.state).toBe('failed');
    expect(t.s.svc.detail(t.B).error).toMatchObject({ run: 'screen' });
  });

  it("a score asked on a stopped hand job does not turn into the chain's screen", async () => {
    const t = twoSitesM(() => OUT.match);
    db().update(jobs).set({ byHand: true }).where(eq(jobs.id, t.B)).run();
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    db().delete(runs).where(and(eq(runs.jobId, t.B), eq(runs.kind, 'research'))).run();
    db().update(jobs).set({ status: 'initialized', duplicateOf: t.A }).where(eq(jobs.id, t.B)).run();
    const screens = runsOf(t.B, 'screen').length;
    t.s.svc.run(t.B, 'score');
    await flush();
    expect(runsOf(t.B, 'screen')).toHaveLength(screens);
    expect(runsOf(t.B, 'score').length).toBeGreaterThan(1);
  });
  /** B flagged by the match (stopped), then its research is asked for and fails for good. */
  async function flaggedThenResearchFails() {
    let B = 0;
    const t = twoSitesM((r) => (r.jobId === B ? { copyOf: t.A, checked: [t.A], failed: false } : OUT.match), (r) => (r.jobId === B && r.kind === 'research' ? err('unknown', 'boom') : 'ok'));
    B = t.B;
    t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    t.s.svc.run(B, 'research');
    await flush();
    expect(kinds(B)).toContain('research:failed');
    return t;
  }
  it('a stopped copy shows the failure of a research the user started after the flag', async () => {
    const t = await flaggedThenResearchFails();
    expect(flagOf(t.B)?.status).toBe('initialized');
    expect(t.s.svc.detail(t.B).error).toMatchObject({ run: 'research' });
  });
  it('a flagged copy carried on by Apply anyway shows the failure of its later run', async () => {
    const t = await flaggedThenResearchFails();
    db().update(jobs).set({ applyAgainAt: new Date() }).where(eq(jobs.id, t.B)).run();
    expect(t.s.svc.detail(t.B).error).toMatchObject({ run: 'research' });
  });

  // carry-on (resumeStep), Not the same job, Apply anyway.
  const FULL = ['read:done', 'match:done', 'screen:done', 'research:done', 'score:done'];

  it('Not the same job on an exact-flagged copy with no other look-alike carries on from the screen; its review is not repeated', async () => {
    let judged = 0;
    const t = twoSitesM((r) => { if (r.jobId === t.B) judged++; return OUT.match; });
    t.s.start();
    await flush();
    expect(kinds(t.B)).toEqual(['read:done', 'match:done']);
    t.s.svc.notDuplicate(t.B);
    await flush();
    expect(kinds(t.B)).toEqual(FULL);
    expect(judged).toBe(1); // nothing else was left to judge, so "Not the same job" queues no second review
  });

  describe('Not the same job on an exact-flagged copy never queues another check (backlog 200)', () => {
    /** A and B are one role (B is flagged at its read, and its review says "not the same" having checked A only); C is another title at
     * the same company and applied: a candidate the review of A never took. The judge's later verdicts are `next`. */
    const setup = async () => {
      let next: unknown = OUT.match;
      const asked: number[] = [];
      let first = true;
      const t = twoSitesM((r) => {
        if (r.jobId !== t.B) return OUT.match;
        asked.push(r.id);
        if (first) { first = false; return { copyOf: null, checked: [t.A], failed: false }; }
        return next;
      });
      const [C] = mkJobs(t.s.svc, 1);
      t.roles[C] = { companyName: 'Acme, Inc.', positionTitle: 'Staff Engineer' };
      t.s.start();
      await flush();
      t.s.svc.setStatus(C, 'applied', 'user');
      return Object.assign(t, { C, asked, judge: (v: unknown) => { next = v; } });
    };

    it('(a) the review said not the same: no match is queued and the copy carries on', async () => {
      const t = await setup();
      expect([flagOf(t.B)?.duplicateOf, kinds(t.B)]).toEqual([t.A, ['read:done', 'match:done']]);
      t.s.svc.notDuplicate(t.B);
      await flush();
      expect([t.asked.length, kinds(t.B), flagOf(t.B)?.duplicateOf, statusOf(t.B)]).toEqual([1, FULL, null, 'ingested']);
    });

    it('(c) with Apply anyway on, Not the same job judges nothing more (a verdict could not flag it)', async () => {
      const t = await setup();
      t.s.svc.applyAgain(t.B, true);
      await flush();
      expect(statusOf(t.B)).toBe('ingested');
      t.s.svc.notDuplicate(t.B);
      await flush();
      expect([t.asked.length, flagOf(t.B)?.duplicateOf, statusOf(t.B)]).toEqual([1, null, 'ingested']); // only the flag's own review
    });

    it('(d) an Inbox job (not stopped) left flagged clears the flag and queues no match', async () => {
      const t = await setup();
      t.s.svc.applyAgain(t.B, true); // to the Inbox ...
      await flush();
      db().update(jobs).set({ applyAgainAt: null }).where(eq(jobs.id, t.B)).run(); // ... then the undone override leaves it flagged, ingested, not stopped
      expect([statusOf(t.B), stoppedByFlag(flagOf(t.B)!)]).toEqual(['ingested', false]);
      t.s.svc.notDuplicate(t.B);
      await flush();
      expect([t.asked.length, flagOf(t.B)?.duplicateOf, statusOf(t.B)]).toEqual([1, null, 'ingested']);
    });

    it('(b) an exact flag with no review since its read (a row flagged before reviews existed): no match is queued', async () => {
      const t = await setup();
      db().delete(runs).where(and(eq(runs.jobId, t.B), eq(runs.kind, 'match'))).run();
      t.s.svc.notDuplicate(t.B);
      await flush();
      expect([t.asked.length, flagOf(t.B)?.duplicateOf, kinds(t.B), statusOf(t.B)]).toEqual([1, null, ['read:done', 'screen:done', 'research:done', 'score:done'], 'ingested']);
    });
  });

  it('a judge-flagged copy, newest run a done match, Not the same job carries it on from the screen', async () => {
    const t = twoSitesM((r) => (r.jobId === t.B ? { copyOf: t.A, checked: [t.A], failed: false } : OUT.match));
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    expect([flagOf(t.B)?.duplicateOf, kinds(t.B)]).toEqual([t.A, ['read:done', 'match:done']]);
    t.s.svc.notDuplicate(t.B);
    await flush();
    expect([flagOf(t.B)?.duplicateOf, kinds(t.B), statusOf(t.B)]).toEqual([null, FULL, 'ingested']);
  });

  it.each(['notDuplicate', 'applyAgain'] as const)('%s: read, failed match, screen and research done, Check again flags; the carry-on queues the score only', async (how) => {
    let B = 0;
    let verdict: unknown = { copyOf: null, checked: [], failed: true };
    let holdResearch = true;
    const t = twoSitesM(() => verdict, (r) => (r.jobId === B && r.kind === 'research' && holdResearch ? 'hold' : 'ok'));
    B = t.B;
    t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    verdict = { copyOf: t.A, checked: [t.A], failed: false };
    t.s.svc.run(B, 'match');
    await flush();
    holdResearch = false;
    t.f.of(B, 'research')[0].resolve();
    await flush();
    expect(runsOf(B, 'score')).toEqual([]);
    if (how === 'notDuplicate') t.s.svc.notDuplicate(B); else t.s.svc.applyAgain(B, true);
    await flush();
    expect(runsOf(B, 'match')).toHaveLength(2);
    expect(runsOf(B, 'screen')).toHaveLength(1);
    expect(runsOf(B, 'score').map((r) => r.state)).toEqual(['done']);
    expect(statusOf(B)).toBe('ingested');
  });

  it('Apply anyway on an exact-flagged copy reaches the Inbox with its flag; the judge is not called again', async () => {
    let judged = 0;
    const t = twoSitesM((r) => { if (r.jobId === t.B) judged++; return OUT.match; });
    t.s.start();
    await flush();
    expect(judged).toBe(1); // the flag's own review
    t.s.svc.applyAgain(t.B, true);
    await flush();
    expect([statusOf(t.B), flagOf(t.B)?.duplicateOf, runsOf(t.B, 'match').length, judged]).toEqual(['ingested', t.A, 1, 1]);
  });

  it('a carried-on copy whose research fails shows the error, and its Retry is taken', async () => {
    let B = 0;
    const t = twoSitesM(() => OUT.match, (r) => (r.jobId === B && r.kind === 'research' ? err('unknown', 'boom') : 'ok'));
    B = t.B;
    t.s.start();
    await flush();
    t.s.svc.applyAgain(B, true);
    await flush();
    expect(t.s.svc.list().jobs.find((j) => j.id === B)?.error).toMatchObject({ run: 'research' });
    expect(() => t.s.svc.run(B, 'research')).not.toThrow();
  });

  it('a re-read of an initialized copy after Apply anyway is flagged again, queues its review, and carries on to the screen', async () => {
    let judged = 0;
    const t = twoSitesM((r) => { if (r.jobId === t.B) judged++; return OUT.match; });
    t.s.start();
    await flush(); // B flagged at its read
    t.s.pipe.pauseAi('ai_quota', 'test'); // hold the carry-on screen so B is still initialized when it is re-read
    t.s.svc.applyAgain(t.B, true);
    t.s.svc.run(t.B, 'read'); // supersedes the queued screen
    t.s.pipe.resumeAi();
    await flush();
    expect(kinds(t.B).filter((k) => !k.endsWith(':superseded'))).toEqual(['read:done', 'match:done', 'read:done', 'match:done', 'screen:done', 'research:done', 'score:done']);
    expect([statusOf(t.B), flagOf(t.B)?.duplicateOf, judged]).toEqual(['ingested', t.A, 2]); // a review for each read; neither moves the job (I2)
  });

  it('a judge verdict naming a copy never flags a job with Apply anyway', async () => {
    let B = 0;
    let holdResearch = true;
    const t = twoSitesM((r) => (r.jobId === B ? { copyOf: t.A, checked: [t.A], failed: false } : OUT.match), (r) => (r.jobId === B && r.kind === 'research' && holdResearch ? 'hold' : 'ok'));
    B = t.B;
    t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' }; // no exact flag
    db().update(jobs).set({ applyAgainAt: new Date() }).where(eq(jobs.id, B)).run();
    t.s.start();
    await flush();
    t.s.svc.run(B, 'match');
    await flush();
    holdResearch = false;
    t.f.of(B, 'research')[0].resolve();
    await flush();
    expect([flagOf(B)?.duplicateOf, runsOf(B, 'match').map((r) => r.state), statusOf(B)]).toEqual([null, ['done'], 'ingested']);
  });

  // A match judges every look-alike in one pass: Not the same job never queues another one.
  describe('Not the same job on an AI-flagged copy never queues another check (backlog 200)', () => {
    /** A and C applied, at one company with B under three titles: B's candidates are A and C. B's first judge says same as A, having
     * checked A only (or both, `checkedAll`); `next` is every later verdict. */
    const flaggedVsA = async (opts: { checkedAll?: boolean; firstFails?: boolean; plan?: (run: RunRow, nth: number) => Behaviour } = {}) => {
      let C = 0;
      let next: unknown = OUT.match;
      let first = true;
      const t = twoSitesM((r) => {
        if (r.jobId !== t.B) return OUT.match;
        if (!first) return next;
        first = false;
        if (opts.firstFails) return { copyOf: null, checked: [], failed: true };
        return { copyOf: t.A, checked: opts.checkedAll ? [C, t.A] : [t.A], failed: false };
      }, opts.plan);
      [C] = mkJobs(t.s.svc, 1);
      t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      t.roles[C] = { companyName: 'Acme, Inc.', positionTitle: 'Staff Engineer' };
      t.s.pipe.pauseAi('ai_quota', 'test'); // B's judge waits until A and C are read and applied
      t.s.start();
      await flush();
      return Object.assign(t, { C, judge: (v: unknown) => { next = v; } });
    };
    const applyAC = async (t: Awaited<ReturnType<typeof flaggedVsA>>) => {
      t.s.pipe.resumeAi();
      await flush();
      for (const id of [t.A, t.C]) if (statusOf(id) === 'ingested') t.s.svc.setStatus(id, 'applied', 'user');
    };

    it('a candidate the judge never checked is not judged: the copy carries on from the screen', async () => {
      const t = await flaggedVsA();
      await applyAC(t);
      expect([flagOf(t.B)?.duplicateOf, kinds(t.B)]).toEqual([t.A, ['read:done', 'match:done']]);
      t.judge({ copyOf: t.C, checked: [t.C], failed: false }); // never asked
      t.s.svc.notDuplicate(t.B);
      await flush();
      expect([flagOf(t.B)?.duplicateOf, kinds(t.B), statusOf(t.B)]).toEqual([null, ['read:done', 'match:done', 'screen:done', 'research:done', 'score:done'], 'ingested']);
    });



    it('after the screen and research ran, Different carries on through the missing step (the score), not a fixed screen', async () => {
      let B = 0;
      let holdResearch = true;
      const t = await flaggedVsA({ firstFails: true, plan: (r) => (r.jobId === B && r.kind === 'research' && holdResearch ? 'hold' : 'ok') });
      B = t.B;
      await applyAC(t);
      // B's first judge failed and its chain went on; a Check again then says same as A, having checked A only.
      t.judge({ copyOf: t.A, checked: [t.A], failed: false });
      t.s.svc.run(B, 'match');
      await flush();
      holdResearch = false;
      t.f.of(B, 'research')[0].resolve();
      await flush();
      expect([flagOf(B)?.duplicateOf, runsOf(B, 'score')]).toEqual([t.A, []]);
      t.judge({ copyOf: null, checked: [t.C], failed: false });
      t.s.svc.notDuplicate(B);
      await flush();
      expect(runsOf(B, 'match')).toHaveLength(2); // no match queued by the answer
      expect(runsOf(B, 'screen')).toHaveLength(1);
      expect(runsOf(B, 'score').map((r) => r.state)).toEqual(['done']);
      expect(statusOf(B)).toBe('ingested');
    });

    it('with every step already done (a score that finished on the stopped copy) Different reaches the Inbox', async () => {
      let B = 0;
      let holdResearch = true;
      const t = await flaggedVsA({ firstFails: true, plan: (r) => (r.jobId === B && r.kind === 'research' && holdResearch ? 'hold' : 'ok') });
      B = t.B;
      await applyAC(t);
      t.judge({ copyOf: t.A, checked: [t.A], failed: false });
      t.s.svc.run(B, 'match'); // Check again flags B mid-chain
      await flush();
      holdResearch = false;
      t.f.of(B, 'research')[0].resolve();
      await flush();
      t.s.svc.run(B, 'score'); // asked on the stopped copy: it finishes under the side-path guard
      await flush();
      expect([statusOf(B), runsOf(B, 'score').map((r) => r.state)]).toEqual(['initialized', ['done']]);
      t.judge({ copyOf: null, checked: [t.C], failed: false });
      t.s.svc.notDuplicate(B);
      await flush();
      expect([runsOf(B, 'match').length, runsOf(B, 'score').length, statusOf(B)]).toEqual([2, 1, 'ingested']);
    });
  });

  // A live match built its looks before the dismissal: Not the same job leaves it running, and its end skips the dismissed job.
  describe('Not the same job while a match is live', () => {
    /** Each B match waits for its own verdict (`verdict(i, v)` settles the i-th, 0-based); A and C are judged at once. */
    const heldJudge = () => {
      const pending: ((v: unknown) => void)[] = [];
      const t = twoSitesM((r) => (r.jobId === t.B ? new Promise((res) => pending.push(res)) : OUT.match));
      t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      return Object.assign(t, { verdict: (i: number, v: unknown) => pending[i](v), count: () => pending.length });
    };
    const live = (id: number) => runsOf(id, 'match').filter((r) => r.state === 'queued' || r.state === 'running');

    it('an Inbox job re-read under a kept judge flag: the running match stays; its late "same" about the dismissed job writes nothing', async () => {
      const t = heldJudge();
      t.s.start();
      await flush();
      t.verdict(0, { copyOf: null, checked: [t.A], failed: false });
      await flush();
      expect(statusOf(t.B)).toBe('ingested');
      t.s.svc.setStatus(t.A, 'applied', 'user');
      t.s.svc.run(t.B, 'match'); // a Check again flags the Inbox job
      await flush();
      t.verdict(1, { copyOf: t.A, checked: [t.A], failed: false });
      await flush();
      t.s.svc.run(t.B, 'read'); // re-read keeps the judge's flag; its own match runs
      await flush();
      expect([flagOf(t.B)?.duplicateOf, live(t.B).map((r) => r.state), t.count()]).toEqual([t.A, ['running'], 3]);
      t.s.svc.notDuplicate(t.B);
      await flush();
      expect([live(t.B).length, t.count(), flagOf(t.B)?.duplicateOf]).toEqual([1, 3, null]);
      t.verdict(2, { copyOf: t.A, checked: [t.A], failed: false }); // judged before the dismissal
      await flush();
      expect([flagOf(t.B)?.duplicateOf, statusOf(t.B), live(t.B)]).toEqual([null, 'ingested', []]);
      expect(runsOf(t.B, 'score').filter((r) => r.state === 'done')).toHaveLength(2); // the re-read's chain ran
    });

    it('a stopped copy with a Check again running: it stays the one live match, and its end carries the chain on', async () => {
      const t = heldJudge();
      t.s.start();
      await flush();
      t.verdict(0, { copyOf: t.A, checked: [t.A], failed: false });
      await flush();
      expect([flagOf(t.B)?.duplicateOf, statusOf(t.B)]).toEqual([t.A, 'initialized']);
      t.s.svc.run(t.B, 'match'); // Check again, running
      await flush();
      t.s.svc.notDuplicate(t.B);
      await flush();
      expect([live(t.B).length, t.count(), flagOf(t.B)?.duplicateOf]).toEqual([1, 2, null]);
      t.verdict(1, { copyOf: t.A, checked: [t.A], failed: false });
      await flush();
      expect([flagOf(t.B)?.duplicateOf, kinds(t.B).filter((k) => !k.endsWith(':superseded')), statusOf(t.B)])
        .toEqual([null, ['read:done', 'match:done', 'match:done', 'screen:done', 'research:done', 'score:done'], 'ingested']);
    });

    it('a queued match (Claude paused) is never doubled', async () => {
      const t = heldJudge();
      t.s.start();
      await flush();
      t.verdict(0, { copyOf: t.A, checked: [t.A], failed: false });
      await flush();
      t.s.pipe.pauseAi('ai_quota', 'test');
      t.s.svc.run(t.B, 'match');
      t.s.svc.notDuplicate(t.B);
      expect(live(t.B).map((r) => r.state)).toEqual(['queued']);
      t.s.pipe.resumeAi();
      await flush();
      expect(t.count()).toBe(2);
      t.verdict(1, { copyOf: null, checked: [], failed: false });
      await flush();
      expect([flagOf(t.B)?.duplicateOf, statusOf(t.B)]).toEqual([null, 'ingested']);
    });
  });

  // A re-read of an Inbox job that the judge flags ends at the match (an Inbox job is never stopped); the note's buttons restart it.
  // I24 under a live run: a stopped copy (the flag came after its read, as a Check again or the research-time exact check sets it)
  // whose chain still misses research and score, or also its screen, has one run of the job live when a button is pressed.
  describe('I24: either button with a live run of the job leaves a queued step or the Inbox, and the chain completes', () => {
    const live = (id: number) => runsOf(id).filter((r) => r.state === 'queued' || r.state === 'running');
    const cases = (['match', 'screen', 'research'] as const).flatMap((kind) => (['queued', 'running'] as const).flatMap((state) =>
      (['notDuplicate', 'applyAgain'] as const).flatMap((how) => [true, false].map((screenDone) => [kind, state, how, screenDone] as const))));
    it.each(cases)('a %s %s, then %s (screen done: %s)', async (kind, state, how, screenDone) => {
      let B = 0;
      let hold: string | null = null;
      let releaseMatch: (() => void) | null = null;
      let first = true;
      const different = { copyOf: null, checked: [], failed: false };
      const t = twoSitesM((r) => {
        if (r.jobId !== B) return OUT.match;
        if (first) { first = false; return { copyOf: null, checked: [], failed: true }; } // the first judge failed: its chain went on
        return hold === 'match' ? new Promise((res) => (releaseMatch = () => res(different))) : different;
      }, (r) => (r.jobId === B && r.kind === hold ? 'hold' : 'ok'));
      B = t.B;
      t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      t.s.start();
      await flush();
      expect(statusOf(B)).toBe('ingested');
      // Stopped mid-chain: flagged after its read, research failed, no score (and, in half the arms, its screen cut).
      db().update(jobs).set({ status: 'initialized', duplicateOf: t.A }).where(eq(jobs.id, B)).run();
      db().delete(runs).where(and(eq(runs.jobId, B), eq(runs.kind, 'score'))).run();
      db().update(runs).set({ state: 'failed' }).where(and(eq(runs.jobId, B), eq(runs.kind, 'research'))).run();
      if (!screenDone) db().update(runs).set({ state: 'superseded' }).where(and(eq(runs.jobId, B), eq(runs.kind, 'screen'))).run();
      if (state === 'queued') t.s.pipe.pauseAi('ai_quota', 'test');
      else hold = kind;
      t.s.pipe.enqueue(B, kind); // the live run: a Check again, or a step the user started
      await flush();
      expect(runsOf(B, kind).at(-1)?.state).toBe(state);
      if (how === 'notDuplicate') t.s.svc.notDuplicate(B); else t.s.svc.applyAgain(B, true);
      await flush();
      expect(live(B).length > 0 || statusOf(B) === 'ingested').toBe(true);
      hold = null;
      if (state === 'queued') t.s.pipe.resumeAi();
      else if (kind === 'match') releaseMatch!();
      else t.f.of(B, kind).filter((c) => !c.settled).forEach((c) => c.resolve());
      await flush();
      expect([statusOf(B), live(B)]).toEqual(['ingested', []]);
      const read = runsOf(B).filter((r) => r.kind === 'read' && r.state === 'done').at(-1)!;
      const since = (k: RunKind) => runsOf(B, k).filter((r) => r.id > read.id && r.state === 'done').length;
      expect([since('screen') >= 1, since('research'), since('score')]).toEqual([true, 1, 1]);
    });
  });

  // An ordinary job keeps base 694cfafb6's quick-check rule: a research or score that failed is never run again unasked.
  describe('an ordinary job: the quick check never re-runs a failed research or score', () => {
    const n = (id: number, k: RunKind) => runsOf(id, k).length;
    const normal = (plan: (run: RunRow, nth: number) => Behaviour) => {
      const f = fakes(plan);
      const s = system(f);
      return { f, s, ids: mkJobs(s.svc, 2) };
    };
    it('RV2-N5 screen fails; the user runs research (fails); Retry the screen: two research runs, as on base', async () => {
      const t = normal((r) => (r.kind === 'screen' && r.attempts === 0 && n(r.jobId, 'screen') === 1 ? err('unknown', 'boom') : r.kind === 'research' ? err('unknown', 'boom') : 'ok'));
      t.s.start();
      await flush();
      for (const id of t.ids) t.s.svc.run(id, 'research');
      await flush();
      for (const id of t.ids) t.s.svc.run(id, 'screen');
      await flush();
      for (const id of t.ids) expect(runsOf(id, 'research').map((r) => r.state)).toEqual(['failed', 'failed']);
    });
    it.each(['research-fails', 'score-fails', 'both-ok'] as const)("RV2-N6 one job's screen held, the user's research on it settles first (%s); the screen then finishes; the other job is a control", async (mode) => {
      let X = 0;
      let hold = true;
      const t = normal((r) => {
        if (r.jobId === X && r.kind === 'screen' && hold) return 'hold';
        if (r.jobId === X && mode === 'research-fails' && r.kind === 'research') return err('unknown', 'boom');
        if (r.jobId === X && mode === 'score-fails' && r.kind === 'score') return err('unknown', 'boom');
        return 'ok';
      });
      X = t.ids[0];
      t.s.start();
      await flush();
      expect(runsOf(X, 'screen').map((r) => r.state)).toEqual(['running']);
      t.s.svc.run(X, 'research');
      await flush();
      hold = false;
      t.f.of(X, 'screen')[0].resolve();
      await flush();
      expect(kinds(t.ids[1])).toEqual(['read:done', 'match:done', 'screen:done', 'research:done', 'score:done']);
      expect([n(X, 'research'), n(X, 'score')]).toEqual(mode === 'research-fails' ? [1, 0] : [1, 1]);
    });
  });

  it('a resume match cut by archive keeps its intent on restore and still carries the chain to the Inbox', async () => {
    let verdict: unknown = { copyOf: null, checked: [], failed: false };
    const t = twoSitesM((r) => (r.jobId === t.B ? verdict : OUT.match));
    t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
    t.s.start();
    await flush();
    expect(statusOf(t.B)).toBe('ingested');
    // A carried-on copy (flag kept by Apply anyway) mid-chain: screen done, no score yet. A plain match cut here would get the score queued
    // beside it on restore; a resume match must not.
    db().update(jobs).set({ status: 'initialized', duplicateOf: t.A, applyAgainAt: new Date() }).where(eq(jobs.id, t.B)).run();
    db().delete(runs).where(and(eq(runs.jobId, t.B), eq(runs.kind, 'score'))).run();
    t.s.pipe.pauseAi('ai_quota', 'test');
    t.s.svc.run(t.B, 'match'); // a Check again, queued
    t.s.pipe.enqueue(t.B, 'match', undefined, 'resume'); // a resume match a row from before backlog 200 left queued
    const queued = () => runsOf(t.B, 'match').filter((r) => r.state === 'queued').map((r) => r.intent);
    expect(queued()).toEqual(['resume']);
    t.s.svc.patch(t.B, { archived: true });
    t.s.svc.patch(t.B, { archived: false });
    expect(runsOf(t.B).filter((r) => r.state === 'queued').map((r) => `${r.kind}:${r.intent}`)).toEqual(['match:resume']); // it carries on itself
    verdict = { copyOf: null, checked: [], failed: false };
    t.s.pipe.resumeAi();
    await flush();
    expect([runsOf(t.B, 'score').map((r) => r.state), statusOf(t.B)]).toEqual([['done'], 'ingested']);
  });

  describe("the match's and the screen's carry-on rules", () => {
    /** B through its first pass (judge failed), then shaped by `shape`; `hold` holds that kind of B's runs. */
    const shaped = async (shape: () => void, judge: unknown = { copyOf: null, checked: [], failed: false }) => {
      let B = 0;
      let first = true;
      const h = { kind: null as string | null };
      const t = twoSitesM((r) => {
        if (r.jobId !== B) return OUT.match;
        if (first) { first = false; return { copyOf: null, checked: [], failed: true }; }
        return judge;
      }, (r) => (r.jobId === B && r.kind === h.kind ? 'hold' : 'ok'));
      B = t.B;
      t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      t.s.start();
      await flush();
      expect(statusOf(B)).toBe('ingested');
      shape.call({ B, A: t.A });
      return Object.assign(t, { h });
    };
    const live = (id: number) => runsOf(id).filter((r) => r.state === 'queued' || r.state === 'running');

    it('a Check again with no dismissal, on a job missing its research and score, queues nothing (only a resume match carries on)', async () => {
      const t = await shaped(function (this: { B: number }) {
        db().delete(runs).where(and(eq(runs.jobId, this.B), eq(runs.kind, 'score'))).run();
        db().update(runs).set({ state: 'failed' }).where(and(eq(runs.jobId, this.B), eq(runs.kind, 'research'))).run();
      });
      t.s.svc.run(t.B, 'match');
      await flush();
      expect([runsOf(t.B, 'match').at(-1)?.state, live(t.B)]).toEqual(['done', []]);
    });

    it("Not the same job's match finishing while a research runs leaves that research to carry on: not superseded, one score", async () => {
      const t = await shaped(function (this: { B: number; A: number }) {
        db().update(jobs).set({ status: 'initialized', duplicateOf: this.A }).where(eq(jobs.id, this.B)).run(); // the research-time exact check
        db().delete(runs).where(and(eq(runs.jobId, this.B), inArray(runs.kind, ['research', 'score']))).run();
      });
      t.h.kind = 'research';
      t.s.pipe.enqueue(t.B, 'research'); // asked by the user, running
      await flush();
      t.s.pipe.pauseAi('ai_quota', 'test');
      t.s.svc.run(t.B, 'match'); // a Check again, queued
      t.s.svc.notDuplicate(t.B); // replaces it with a resume match
      t.s.pipe.resumeAi();
      await flush();
      expect([runsOf(t.B, 'match').at(-1)?.state, runsOf(t.B, 'research').map((r) => r.state)]).toEqual(['done', ['running']]);
      t.h.kind = null;
      t.f.of(t.B, 'research').filter((c) => !c.settled).forEach((c) => c.resolve());
      await flush();
      expect([statusOf(t.B), runsOf(t.B, 'score').map((r) => r.state), live(t.B)]).toEqual(['ingested', ['done'], []]);
    });

    it('a carry-on never retries a score that failed since the read: only the missing screen is queued, as for any job', async () => {
      const t = await shaped(function (this: { B: number; A: number }) {
        db().update(jobs).set({ status: 'initialized', duplicateOf: this.A }).where(eq(jobs.id, this.B)).run();
        db().update(runs).set({ state: 'failed' }).where(and(eq(runs.jobId, this.B), eq(runs.kind, 'score'))).run();
        db().update(runs).set({ state: 'superseded' }).where(and(eq(runs.jobId, this.B), eq(runs.kind, 'screen'))).run();
      });
      t.s.svc.applyAgain(t.B, true);
      await flush();
      expect([runsOf(t.B, 'screen').map((r) => r.state), runsOf(t.B, 'score').map((r) => r.state), live(t.B)]).toEqual([['superseded', 'done'], ['failed'], []]);
    });

    it('a screen finishing after a research that finished on the stopped copy queues the score', async () => {
      const t = await shaped(function (this: { B: number; A: number }) {
        db().update(jobs).set({ status: 'initialized', duplicateOf: this.A }).where(eq(jobs.id, this.B)).run();
        db().delete(runs).where(and(eq(runs.jobId, this.B), eq(runs.kind, 'score'))).run();
        db().update(runs).set({ state: 'superseded' }).where(and(eq(runs.jobId, this.B), eq(runs.kind, 'screen'))).run(); // research done, no screen
      });
      t.s.svc.applyAgain(t.B, true);
      await flush();
      expect([statusOf(t.B), runsOf(t.B, 'research').length, runsOf(t.B, 'score').map((r) => r.state)]).toEqual(['ingested', 1, ['done']]);
    });
  });

  // A carry-on whose queued steps are cut (Undo of Apply anyway, archive) and then pressed again or restored: the superseded runs must not
  // hide the failed research or the missing score before them.
  describe('I24 after a cut: Undo then press again, or archive then restore, still leaves a queued step or the Inbox', () => {
    const live = (id: number) => runsOf(id).filter((r) => r.state === 'queued' || r.state === 'running');
    // refresh: a Re-run research (intent refresh) the user queued; a cut one runs again as a refresh (I8).
    const cases = (['none', 'match', 'screen', 'research', 'refresh'] as const).flatMap((kind) => [true, false].flatMap((screenDone) => [
      ['applyAgain', 'undo-press', kind, screenDone] as const, ['applyAgain', 'archive-restore', kind, screenDone] as const,
      ['notDuplicate', 'archive-restore', kind, screenDone] as const]));
    it.each(cases)('%s, then %s, with a queued %s (screen done: %s)', async (how, cut, kind, screenDone) => {
      let B = 0;
      let first = true;
      const t = twoSitesM((r) => {
        if (r.jobId !== B) return OUT.match;
        if (first) { first = false; return { copyOf: null, checked: [], failed: true }; }
        return { copyOf: null, checked: [], failed: false };
      });
      B = t.B;
      t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      t.s.start();
      await flush();
      expect(statusOf(B)).toBe('ingested');
      db().update(jobs).set({ status: 'initialized', duplicateOf: t.A }).where(eq(jobs.id, B)).run();
      db().delete(runs).where(and(eq(runs.jobId, B), eq(runs.kind, 'score'))).run();
      db().update(runs).set({ state: 'failed' }).where(and(eq(runs.jobId, B), eq(runs.kind, 'research'))).run();
      if (!screenDone) db().update(runs).set({ state: 'superseded' }).where(and(eq(runs.jobId, B), eq(runs.kind, 'screen'))).run();
      t.s.pipe.pauseAi('ai_quota', 'test'); // every queued step stays queued until the cut
      if (kind === 'refresh') t.s.pipe.enqueue(B, 'research', undefined, 'refresh');
      else if (kind !== 'none') t.s.pipe.enqueue(B, kind);
      const press = () => (how === 'notDuplicate' ? t.s.svc.notDuplicate(B) : t.s.svc.applyAgain(B, true));
      press();
      expect(live(B).length > 0 || statusOf(B) === 'ingested').toBe(true);
      if (cut === 'undo-press') { t.s.svc.applyAgain(B, false); press(); }
      else {
        t.s.svc.patch(B, { archived: true });
        const cutRuns = runsOf(B).filter((r) => r.state === 'superseded').length;
        t.s.svc.patch(B, { archived: false });
        expect(runsOf(B).filter((r) => r.state === 'superseded').length).toBe(cutRuns); // restore queues each step once, superseding none
      }
      expect(live(B).length > 0 || statusOf(B) === 'ingested').toBe(true);
      t.s.pipe.resumeAi();
      await flush();
      expect([statusOf(B), live(B)]).toEqual(['ingested', []]);
      const read = runsOf(B).filter((r) => r.kind === 'read' && r.state === 'done').at(-1)!;
      const since = (k: RunKind) => runsOf(B, k).filter((r) => r.id > read.id && r.state === 'done').length;
      expect([since('screen') >= 1, since('research'), since('score')]).toEqual([true, 1, 1]);
      if (kind === 'refresh') expect(runsOf(B, 'research').filter((r) => r.state === 'done').map((r) => r.intent)).toEqual(['refresh']);
    });

    it.each(['undo-press', 'archive-restore'] as const)('research done, no score, screen cut; Apply anyway, then %s: the cut score never hides that none ran', async (cut) => {
      const t = twoSitesM(() => ({ copyOf: null, checked: [], failed: false }));
      t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      t.s.start();
      await flush();
      db().update(jobs).set({ status: 'initialized', duplicateOf: t.A }).where(eq(jobs.id, t.B)).run();
      db().delete(runs).where(and(eq(runs.jobId, t.B), eq(runs.kind, 'score'))).run();
      db().update(runs).set({ state: 'superseded' }).where(and(eq(runs.jobId, t.B), eq(runs.kind, 'screen'))).run();
      t.s.pipe.pauseAi('ai_quota', 'test');
      t.s.svc.applyAgain(t.B, true); // queues the screen and the score
      expect(runsOf(t.B, 'score').map((r) => r.state)).toEqual(['queued']);
      if (cut === 'undo-press') { t.s.svc.applyAgain(t.B, false); t.s.svc.applyAgain(t.B, true); }
      else { t.s.svc.patch(t.B, { archived: true }); t.s.svc.patch(t.B, { archived: false }); }
      t.s.pipe.resumeAi();
      await flush();
      expect([statusOf(t.B), runsOf(t.B, 'score').map((r) => r.state), live(t.B)]).toEqual(['ingested', ['superseded', 'done'], []]);
    });

    /** The reviewer's fixture: a user research failed while the screen was held, the job was flagged, and archive cut the screen. */
    const stoppedFailedResearch = async (holdFirstScreenOnly: boolean) => {
      let B = 0;
      const n = (k: RunKind) => runsOf(B, k).length;
      const roles: Record<number, object> = {};
      const f = fakes((r) => (r.jobId === B && r.kind === 'research' && n('research') === 1 ? err('unknown', 'boom')
        : r.jobId === B && r.kind === 'screen' && (!holdFirstScreenOnly || n('screen') === 1) ? 'hold' : 'ok'), {}, (r) => ({ ...postOf(r), ...roles[r.jobId] }), () => ({ copyOf: null, checked: [], failed: true }));
      const s = system(f);
      const [A, B0] = mkJobs(s.svc, 2);
      B = B0;
      roles[A] = { companyName: 'Acme, Inc.', positionTitle: 'Senior Engineer' };
      roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      s.start();
      await flush();
      s.svc.run(B, 'research'); // the user's research while the screen is held: fails
      await flush();
      db().update(jobs).set({ duplicateOf: A }).where(eq(jobs.id, B)).run(); // the research-time exact check (stand-in)
      s.svc.patch(B, { archived: true }); // cuts the held screen
      s.svc.patch(B, { archived: false });
      if (holdFirstScreenOnly) s.pipe.pauseAi('ai_quota', 'test'); // the restored screen stays queued (as the reviewer's RV3-4)
      await flush();
      return { f, s, A, B };
    };
    it('RV3-1 Apply anyway, Undo, Apply anyway: one research retry in all, then the Inbox', async () => {
      const t = await stoppedFailedResearch(false);
      t.f.held().forEach((c) => c.resolve());
      t.s.pipe.pauseAi('ai_quota', 'test');
      t.s.svc.applyAgain(t.B, true);
      t.s.svc.applyAgain(t.B, false);
      t.s.svc.applyAgain(t.B, true);
      t.s.pipe.resumeAi();
      await flush();
      t.f.held().forEach((c) => c.resolve());
      await flush();
      expect([runsOf(t.B, 'research').filter((r) => r.state === 'done').length, runsOf(t.B, 'score').filter((r) => r.state === 'done').length, statusOf(t.B)]).toEqual([1, 1, 'ingested']);
      expect(live(t.B)).toEqual([]);
    });
    it('RV3-4 Apply anyway on a released copy with a failed research, then archive and restore: still reaches the Inbox', async () => {
      const t = await stoppedFailedResearch(true);
      t.s.svc.applyAgain(t.B, true); // queues screen + research
      t.s.svc.patch(t.B, { archived: true });
      t.s.svc.patch(t.B, { archived: false });
      t.s.pipe.resumeAi();
      await flush();
      expect([statusOf(t.B), live(t.B)]).toEqual(['ingested', []]);
    });
    /** The reviewer's RV4 fixture: A and B at one company under two titles; B's runs follow `plan`, its judge `match`. */
    const copyPair = (plan: (r: RunRow) => Behaviour, match: (r: RunRow) => unknown) => {
      const roles: Record<number, object> = {};
      const f = fakes(plan, {}, (r) => ({ ...postOf(r), ...roles[r.jobId] }), match);
      const s = system(f);
      const [A, B] = mkJobs(s.svc, 2);
      roles[A] = { companyName: 'Acme, Inc.', positionTitle: 'Senior Engineer' };
      roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      return { f, s, A, B };
    };
    const runSeq = (id: number) => runsOf(id).map((r) => `${r.kind}:${r.state}:${r.intent ?? ''}`);
    // A released copy (Apply anyway, flag kept) whose score failed; the user's Re-run research (refresh) is cut by archive while it runs.
    // The ordinary job is the control: it restores exactly as on base 694cfafb6 (the sequence below is base's, measured there).
    it.each(['carried', 'ordinary'] as const)('RV4-R1 %s job: a refresh research archive cut runs again as a refresh on restore, then the score', async (who) => {
      let B = 0;
      let failScore = true;
      const t = copyPair((r) => (r.jobId === B && r.kind === 'score' && failScore ? err('unknown', 'boom')
        : r.jobId === B && r.kind === 'research' && runsOf(B, 'research').length === 2 ? 'hold' : 'ok'), () => OUT.match);
      B = t.B;
      t.s.start();
      await flush();
      if (who === 'carried') {
        db().update(jobs).set({ duplicateOf: t.A, status: 'initialized' }).where(eq(jobs.id, B)).run(); // a stopped copy (stand-in)
        t.s.svc.applyAgain(B, true);
        await flush();
      }
      failScore = false;
      expect(runsOf(B, 'score').some((r) => r.state === 'failed')).toBe(true);
      t.s.svc.run(B, 'research', false, { intent: 'refresh' });
      await flush();
      expect(runsOf(B, 'research').at(-1)).toMatchObject({ state: 'running', intent: 'refresh' });
      t.s.svc.patch(B, { archived: true });
      t.s.svc.patch(B, { archived: false });
      await flush();
      expect(runsOf(B, 'research').filter((r) => r.intent === 'refresh').map((r) => r.state)).toEqual(['superseded', 'done']);
      expect([statusOf(B), runsOf(B, 'score').at(-1)?.state, live(B)]).toEqual(['ingested', 'done', []]);
      if (who === 'ordinary') {
        expect(runSeq(B)).toEqual(['read:done:', 'match:done:', 'screen:done:', 'research:done:', 'score:failed:', 'research:superseded:refresh',
          'research:done:refresh', 'score:done:']);
      }
    });
    // A dismissed copy (Not the same job) with no screen since the read: its cut Check again carries on itself (to the screen), so restore
    // queues only the match, never a screen alongside the judge.
    it('RV4-A1 a dismissed copy whose Check again archive cut: restore queues the match alone', async () => {
      let B = 0;
      const t = copyPair((r) => (r.jobId === B && r.kind === 'screen' ? err('unknown', 'boom') : 'ok'), () => OUT.match);
      B = t.B;
      t.s.start();
      await flush();
      db().update(runs).set({ state: 'superseded' }).where(and(eq(runs.jobId, B), eq(runs.kind, 'screen'))).run();
      db().update(jobs).set({ status: 'initialized', duplicateOf: null, notDuplicates: [t.A] }).where(eq(jobs.id, B)).run();
      t.s.pipe.pauseAi('ai_quota', 'test');
      t.s.svc.run(B, 'match'); // a Check again
      t.s.svc.patch(B, { archived: true });
      t.s.svc.patch(B, { archived: false });
      expect(runsOf(B).filter((r) => r.state === 'queued').map((r) => `${r.kind}:${r.intent ?? ''}`)).toEqual(['match:']);
    });
    /** A stopped copy (flagged after its read) at its screen: research and score not run since the read, or as `shape` leaves them. */
    const stoppedAtScreen = async (shape: (B: number) => void) => {
      const t = twoSitesM(() => ({ copyOf: null, checked: [], failed: false }));
      t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      t.s.start();
      await flush();
      db().update(jobs).set({ status: 'initialized', duplicateOf: t.A }).where(eq(jobs.id, t.B)).run();
      shape(t.B);
      t.s.pipe.pauseAi('ai_quota', 'test');
      return t;
    };
    it('a released copy with no research since the read: its cut Check again and research restore to the research, then the Inbox', async () => {
      const t = await stoppedAtScreen((B) => db().delete(runs).where(and(eq(runs.jobId, B), inArray(runs.kind, ['research', 'score']))).run());
      t.s.svc.applyAgain(t.B, true); // queues the research
      t.s.svc.run(t.B, 'match'); // a Check again: with a screen since the read it queues nothing
      t.s.svc.patch(t.B, { archived: true });
      t.s.svc.patch(t.B, { archived: false });
      expect(runsOf(t.B).filter((r) => r.state === 'queued').map((r) => r.kind)).toEqual(['match', 'research']);
      t.s.pipe.resumeAi();
      await flush();
      expect([statusOf(t.B), runsOf(t.B, 'research').map((r) => r.state), runsOf(t.B, 'score').map((r) => r.state), live(t.B)])
        .toEqual(['ingested', ['superseded', 'done'], ['done'], []]);
    });
    it('a stopped copy: a Re-run research and a Check again cut by archive, restored, then Not the same job: the research runs again as a refresh', async () => {
      const t = await stoppedAtScreen((B) => {
        db().delete(runs).where(and(eq(runs.jobId, B), eq(runs.kind, 'score'))).run();
        db().update(runs).set({ state: 'failed' }).where(and(eq(runs.jobId, B), eq(runs.kind, 'research'))).run();
      });
      t.s.pipe.enqueue(t.B, 'research', undefined, 'refresh');
      t.s.pipe.enqueue(t.B, 'match');
      t.s.svc.patch(t.B, { archived: true });
      t.s.svc.patch(t.B, { archived: false }); // a stopped copy restores as on base: the earliest cut step, the match
      t.s.svc.notDuplicate(t.B); // replaces the match with a resume match, which carries the chain on
      t.s.pipe.resumeAi();
      await flush();
      expect([statusOf(t.B), runsOf(t.B, 'research').map((r) => `${r.state}:${r.intent ?? ''}`), runsOf(t.B, 'score').map((r) => r.state)])
        .toEqual(['ingested', ['failed:', 'superseded:refresh', 'done:refresh'], ['done']]);
    });
    // The control for an ordinary job: restore re-queues the earliest cut step alone, exactly as on base 694cfafb6 (sequence measured there).
    it('an ordinary job whose research failed while its screen was held: archive and restore re-run the screen only, as on base', async () => {
      let X = 0;
      const f = fakes((r) => (r.jobId === X && r.kind === 'screen' && runsOf(X, 'screen').length === 1 ? 'hold'
        : r.jobId === X && r.kind === 'research' ? err('unknown', 'boom') : 'ok'));
      const s = system(f);
      [X] = mkJobs(s.svc, 1);
      s.start();
      await flush();
      s.svc.run(X, 'research');
      await flush();
      s.svc.patch(X, { archived: true });
      s.svc.patch(X, { archived: false });
      await flush();
      expect(runSeq(X)).toEqual(['read:done:', 'match:done:', 'screen:superseded:', 'research:failed:', 'screen:done:']);
    });
  });

  describe('the note buttons restart an Inbox job whose re-read the judge flagged', () => {
    /** A applied; B and C Inbox jobs at A's company under other titles, both re-read and both judged copies of A. The judge checked
     * A only (`checkedOnly`) or every candidate. */
    const rereadFlagged = async (checkedOnly = false) => {
      let matchOut: unknown = OUT.match;
      const t = twoSitesM((r) => (typeof matchOut === 'function' ? (matchOut as (r: RunRow) => unknown)(r) : matchOut));
      const [C] = mkJobs(t.s.svc, 1);
      t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      t.roles[C] = { companyName: 'Acme, Inc.', positionTitle: 'Staff Engineer' };
      t.s.start();
      await flush();
      expect([statusOf(t.B), statusOf(C)]).toEqual(['ingested', 'ingested']);
      t.s.svc.setStatus(t.A, 'applied', 'user');
      matchOut = (r: RunRow) => ({ copyOf: t.A, checked: checkedOnly ? [t.A] : [t.A, r.jobId === t.B ? C : t.B], failed: false });
      for (const id of [t.B, C]) t.s.svc.run(id, 'read');
      await flush();
      for (const id of [t.B, C]) expect(kinds(id).filter((k) => !k.endsWith(':superseded')).slice(-2)).toEqual(['read:done', 'match:done']);
      matchOut = OUT.match;
      return { ...t, C, judge: (v: unknown) => { matchOut = v; } };
    };
    /** The job's runs since its newest done read. */
    const sinceTheRead = (id: number) => {
      const rs = runsOf(id);
      const read = rs.filter((r) => r.kind === 'read' && r.state === 'done').at(-1)!;
      return rs.filter((r) => r.id > read.id).map((r) => `${r.kind}:${r.state}`);
    };

    it.each(['notDuplicate', 'applyAgain'] as const)('%s on B runs its screen, research and score since the re-read; C stays at its match', async (how) => {
      const t = await rereadFlagged();
      if (how === 'notDuplicate') t.s.svc.notDuplicate(t.B, [t.A]); else t.s.svc.applyAgain(t.B, true);
      await flush();
      expect(sinceTheRead(t.B)).toEqual(['match:done', 'screen:done', 'research:done', 'score:done']);
      expect(statusOf(t.B)).toBe('ingested');
      expect(sinceTheRead(t.C)).toEqual(['match:done']);
      expect(flagOf(t.C)?.duplicateOf).toBe(t.A);
    });

    it.each(['notDuplicate', 'applyAgain'] as const)('%s while a research is running leaves it to carry the chain on: it is not superseded and runs once', async (how) => {
      let B = 0;
      let verdict: unknown = { copyOf: null, checked: [], failed: true };
      const t = twoSitesM(() => verdict, (r) => (r.jobId === B && r.kind === 'research' ? 'hold' : 'ok'));
      B = t.B;
      t.roles[B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      t.s.start();
      await flush();
      verdict = { copyOf: t.A, checked: [t.A], failed: false };
      t.s.svc.run(B, 'match'); // Check again flags B while its research runs
      await flush();
      expect([flagOf(B)?.duplicateOf, runsOf(B, 'research').map((r) => r.state)]).toEqual([t.A, ['running']]);
      if (how === 'notDuplicate') t.s.svc.notDuplicate(B); else t.s.svc.applyAgain(B, true);
      await flush();
      expect(runsOf(B, 'research').map((r) => r.state)).toEqual(['running']);
      t.f.of(B, 'research')[0].resolve();
      await flush();
      expect(sinceTheRead(B)).toEqual(['match:done', 'screen:done', 'research:done', 'match:done', 'score:done']);
      expect(statusOf(B)).toBe('ingested');
    });

    it('Not the same job on a re-read Inbox job with a candidate the judge never checked queues no match', async () => {
      const t = await rereadFlagged(true);
      t.s.svc.setStatus(t.C, 'applied', 'user'); // C, at A's company under another title, is also a candidate of B's
      const before = runsOf(t.B, 'match').length;
      t.s.svc.notDuplicate(t.B);
      await flush();
      expect([runsOf(t.B, 'match').length, flagOf(t.B)?.duplicateOf]).toEqual([before, null]);
    });

    it.each(['notDuplicate', 'applyAgain'] as const)('%s on an Inbox job whose chain since the read is complete queues nothing', async (how) => {
      const t = twoSitesM(() => OUT.match);
      t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      t.s.start();
      await flush();
      t.s.svc.setStatus(t.A, 'applied', 'user');
      db().update(jobs).set({ duplicateOf: t.A }).where(eq(jobs.id, t.B)).run(); // a Check again flagged it after its chain
      const before = runsOf(t.B).length;
      if (how === 'notDuplicate') t.s.svc.notDuplicate(t.B); else t.s.svc.applyAgain(t.B, true);
      await flush();
      expect(runsOf(t.B)).toHaveLength(before);
      expect(statusOf(t.B)).toBe('ingested');
    });
  });

  describe('a copy the AI is sure of moves to Done by itself', () => {
    type T = ReturnType<typeof twoSitesM>;
    /** B (another title: no exact flag) is judged by a held match; `mid` runs while it is out; then it answers `verdict(A)`. */
    async function judged(verdict: (A: number) => unknown, o: { prep?: (t: T) => void; mid?: (t: T) => void; plan?: (r: RunRow, nth: number) => Behaviour } = {}) {
      let release: () => void = () => undefined;
      const out: { v?: unknown } = {};
      const t: T = twoSitesM((r) => (r.jobId === t.B ? new Promise((res) => (release = () => res(out.v))) : OUT.match), o.plan);
      t.roles[t.B] = { companyName: 'Acme, Inc.', positionTitle: 'Platform Engineer' };
      o.prep?.(t);
      t.s.start();
      await flush();
      o.mid?.(t);
      out.v = verdict(t.A);
      release();
      await flush();
      return t;
    }
    const same = (confidence?: number) => (A: number) => ({ copyOf: A, checked: [A], failed: false, ...(confidence !== undefined && { confidence }) });
    const setProfile = (v: Partial<typeof profile.$inferInsert>) => db().update(profile).set(v).where(eq(profile.id, 1)).run();
    const newest = (id: number) => db().select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(desc(statusEvents.id)).get();

    const stays = (t: T) => {
      expect(statusOf(t.B)).not.toBe('done');
      expect(newest(t.B)?.dupRun ?? null).toBeNull();
    };

    /** The still-open check closes A while B's review is out. */
    const closeA = (t: T) => expect(t.s.svc.saveCheck(t.A, flagOf(t.A)!.url, { result: 'closed' }, { code: 'gone', status: 404 })).toBe('closed');
    /** B shares A's title: its read flags it at once, and the held match is the flag's review. */
    const exact = (t: T) => (t.roles[t.B] = { companyName: 'ACME inc', positionTitle: '  senior   engineer!' });

    it('an original that closed while the judge ran is nobody\'s original: no flag, no move, the chain goes on', async () => {
      const t = await judged(same(99), { mid: closeA });
      stays(t);
      expect(flagOf(t.B)?.duplicateOf).toBeNull();
      expect(kinds(t.B)).toEqual(['read:done', 'match:done', 'screen:done', 'research:done', 'score:done']);
      expect(statusOf(t.B)).toBe('ingested');
    });

    it.each([
      ['closed', 'ingested', closeA, null, ['read:done', 'match:done', 'screen:done', 'research:done', 'score:done']],
      ['still open', 'done', undefined, 'A', ['read:done', 'match:done']],
    ])('an exact-flagged copy whose original is %s when its review says same is then %s', async (_name, status, mid, flag, after) => {
      const t = await judged(same(99), { prep: exact, mid });
      expect([statusOf(t.B), flagOf(t.B)?.duplicateOf]).toEqual([status, flag && t.A]);
      expect(kinds(t.B)).toEqual(after);
      expect(newest(t.B)?.dupRun == null).toBe(status !== 'done');
    });

    it('I10: Same job, apply anyway on a moved copy starts its screen; the answer\'s Undo ends that run superseded and aborts its call', async () => {
      let B = 0;
      const t = await judged(same(90), { plan: (r) => (r.jobId === B && r.kind === 'screen' ? 'hold' : 'ok') });
      B = t.B;
      const move = newest(B)!;
      expect(move.dupRun).not.toBeNull();
      t.s.svc.dupAnswer(B, true, move.id);
      await flush();
      expect(runsOf(B, 'screen').map((r) => r.state)).toEqual(['running']);
      t.s.svc.undoDupAnswer(B, move.id);
      await flush();
      expect([runsOf(B, 'screen').map((r) => r.state), t.f.of(B, 'screen')[0].signal.aborted, statusOf(B)]).toEqual([['superseded'], true, 'done']);
    });

    it('I1: same at the line moves it, its event naming the run; the flag and the cancelled queue follow', async () => {
      const t = await judged(same(85));
      expect(newest(t.B)).toMatchObject({ fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', note: 'duplicate', dupRun: runsOf(t.B, 'match')[0].id });
      expect(statusOf(t.B)).toBe('done');
      expect(flagOf(t.B)?.duplicateOf).toBe(t.A);
      expect(runsOf(t.B).filter((r) => r.state === 'queued' || r.state === 'running')).toEqual([]);
    });

    it.each([
      ['one under the line', same(84), undefined],
      ['the switch off', same(99), () => setProfile({ dupAutoOn: false })],
      ['unsure 99', (A: number) => ({ copyOf: null, checked: [A], failed: false, confidence: 99 }), undefined],
      ['no confidence (I13: a dropped one)', same(), undefined],
      ['a custom line of 95 and confidence 90', same(90), () => setProfile({ dupAutoMin: 95 })],
      ['I8: a failed review', () => ({ copyOf: null, checked: [], failed: true, confidence: 99 }), undefined],
    ])('I1: %s: stays', async (_l, verdict, prep) => {
      stays(await judged(verdict, { prep }));
    });

    it('a custom line of 70 moves a 70', async () => {
      const t = await judged(same(70), { prep: () => setProfile({ dupAutoMin: 70 }) });
      expect(statusOf(t.B)).toBe('done');
    });

    it.each([
      ['not initialized', (t: T) => db().update(jobs).set({ status: 'ingested' }).where(eq(jobs.id, t.B)).run()],
      ['snoozed (a snoozed job is never auto-moved)', (t: T) => db().update(jobs).set({ status: 'snoozed', snoozeUntil: new Date(Date.now() + 86_400_000) }).where(eq(jobs.id, t.B)).run()],
      ['archived', (t: T) => db().update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, t.B)).run()],
      ['added by hand', (t: T) => db().update(jobs).set({ byHand: true }).where(eq(jobs.id, t.B)).run()],
      ['Apply anyway on', (t: T) => db().update(jobs).set({ applyAgainAt: new Date() }).where(eq(jobs.id, t.B)).run()],
      ['an open apply run', (t: T) => void db().insert(applyRuns).values({ jobId: t.B, state: APPLY_OPEN_STATES[0], createdAt: new Date() }).run()],
    ])('I2: %s while the judge ran: stays', async (_l, mid) => {
      // the flag already names the original, so only the arm's own condition can stop the move
      stays(await judged(same(99), { mid: (t) => { db().update(jobs).set({ duplicateOf: t.A }).where(eq(jobs.id, t.B)).run(); mid(t); } }));
    });

    it('I3: Not the same job on an exact-flagged copy while its review ran: the old verdict is discarded, nothing moves', async () => {
      const t = await judged(same(99), { prep: (u) => { u.roles[u.B] = { companyName: 'ACME inc', positionTitle: '  senior   engineer!' }; }, mid: (u) => u.s.svc.notDuplicate(u.B) });
      stays(t);
    });

    it('I3: Not the same job on an exact-flagged copy while its review ran: that review saying same about the dismissed job moves nothing', async () => {
      let B = 0;
      const pending: ((v: unknown) => void)[] = [];
      const f = fakes(undefined, {}, (r) => ({ ...postOf(r), companyName: 'Acme, Inc.', positionTitle: 'Senior Engineer' }),
        (r) => (r.jobId === B ? new Promise((res) => pending.push(res)) : OUT.match)); // B's review is held until released
      const s = system(f);
      const [A] = mkJobs(s.svc, 1);
      [B] = mkJobs(s.svc, 1);
      s.start();
      await flush();
      expect(flagOf(B)?.duplicateOf).toBe(A); // the exact flag; its review of A is out
      s.svc.notDuplicate(B);
      await flush();
      expect([flagOf(B)?.duplicateOf, pending.length]).toEqual([null, 1]);
      pending[0]({ copyOf: A, checked: [A], failed: false, confidence: 99 });
      await flush();
      expect([flagOf(B)?.duplicateOf, statusOf(B) === 'done']).toEqual([null, false]);
    });

    it('I9: two postings on one Ashby board, different ids, same 99: stays', async () => {
      const t = await judged(same(99), { prep: (u) => { db().update(jobs).set({ url: 'https://jobs.ashbyhq.com/acme/1111' }).where(eq(jobs.id, u.A)).run(); db().update(jobs).set({ url: 'https://jobs.ashbyhq.com/acme/2222' }).where(eq(jobs.id, u.B)).run(); } });
      expect(flagOf(t.B)?.duplicateOf).toBe(t.A);
      stays(t);
    });

    it('Not the same job on a Done copy whose outcome the user changed clears the flag and queues no AI work', async () => {
      const t = await judged(same(99));
      expect(statusOf(t.B)).toBe('done');
      db().update(jobs).set({ outcome: 'Rejected' }).where(eq(jobs.id, t.B)).run(); // no longer a moved copy
      const before = runsOf(t.B).length;
      t.s.svc.notDuplicate(t.B);
      await flush();
      expect(flagOf(t.B)?.duplicateOf ?? null).toBeNull();
      expect(statusOf(t.B)).toBe('done');
      expect(runsOf(t.B)).toHaveLength(before);
      expect(runsOf(t.B).filter((r) => r.state === 'queued' || r.state === 'running')).toEqual([]);
    });

    it('I10: research running at the move is aborted and queues no score; archive then restore of the moved copy queues nothing, a round still resumes', async () => {
      let B = 0;
      const t = await judged(same(99), {
        prep: (u) => { B = u.B; },
        plan: (r) => (r.jobId === B && r.kind === 'research' ? 'hold' : 'ok'),
        mid: (u) => u.s.svc.run(u.B, 'research'),
      });
      expect(statusOf(t.B)).toBe('done');
      const research = t.f.of(t.B, 'research')[0];
      expect(research.signal.aborted).toBe(true);
      research.reject(research.signal.reason);
      await flush();
      expect(runsOf(t.B, 'score')).toEqual([]);
      expect(runsOf(t.B, 'research').map((r) => r.state)).toEqual(['superseded']);
      t.s.svc.patch(t.B, { archived: true });
      t.s.svc.patch(t.B, { archived: false });
      await flush();
      expect(runsOf(t.B).filter((r) => r.state === 'queued' || r.state === 'running')).toEqual([]);
      const round = db().insert(rounds).values({ jobId: t.B, n: 1, kind: 'tech' }).returning().get().id;
      t.s.pipe.enqueue(t.B, 'round', round);
      t.s.svc.patch(t.B, { archived: true });
      t.s.svc.patch(t.B, { archived: false });
      expect(runsOf(t.B, 'round').map((r) => r.state)).toEqual(['superseded', 'queued']);
    });
  });

});

describe('restoring a job whose post closed', () => {
  it('queues no pipeline run for it, and still does for another job; a round still resumes', () => {
    const s = system(fakes(() => 'hold'));
    const [A, B] = mkJobs(s.svc, 2);
    db().insert(statusEvents).values({ jobId: A, fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', at: new Date(), closedJson: '{"code":"gone"}' }).run();
    const round = db().insert(rounds).values({ jobId: A, n: 1, kind: 'tech' }).returning().get().id;
    s.pipe.enqueue(A, 'round', round);
    for (const id of [A, B]) {
      s.svc.patch(id, { archived: true });
      s.svc.patch(id, { archived: false });
    }
    expect(runsOf(A, 'read').map((r) => r.state)).toEqual(['superseded']);
    expect(runsOf(B, 'read').map((r) => r.state)).toEqual(['superseded', 'queued']);
    expect(runsOf(A, 'round').map((r) => r.state)).toEqual(['superseded', 'queued']);
  });
});

describe('a score run completing on a rated job', () => {
  it('writes one rescore row naming that run (I4)', async () => {
    const s = system(fakes());
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.svc.setScores(A, { pay: 2 });
    s.svc.run(A, 'score');
    await flush();
    const score = runsOf(A, 'score').at(-1)!;
    expect(score.state).toBe('done');
    expect(db().select().from(ratingEvents).where(eq(ratingEvents.kind, 'rescore')).all())
      .toEqual([expect.objectContaining({ jobId: A, scoreRunId: score.id, aiScore: 7, score: 2 })]); // the completed run has no breakdown: only pay 2 has a value
  });
});

describe('same role keyed by the known employer', () => {
  let n = 0; // each call gets its own title, so jobs left on the board by an earlier call in one test never match
  const LAD = { companyName: 'Ladders', postedBy: [{ name: 'Ladders', kind: 'aggregator' }] };
  const direct = (name: string) => ({ companyName: name, postedBy: [] });
  type Cand = { post: object; research?: unknown; readRaw?: string; override?: string; noResearch?: boolean };
  /** Each candidate is read, researched (its research output replaced by `research` when given) and put on the board; then B's read, held until then, finishes. */
  async function sites(cands: Cand[], bPost: object, beforeB?: () => void, out: Partial<Record<RunKind, unknown>> = {}) {
    n++;
    const roles: Record<number, object> = {};
    let B = 0;
    const f = fakes((r) => (r.jobId === B && r.kind === 'read' ? 'hold' : 'ok'), out, (r) => ({ ...postOf(r), positionTitle: `Role ${n}`, ...roles[r.jobId] }));
    const s = system(f);
    const ids = mkJobs(s.svc, cands.length + 1);
    B = ids[cands.length];
    cands.forEach((c, i) => (roles[ids[i]] = c.post));
    roles[B] = bPost;
    s.start();
    await flush();
    cands.forEach((c, i) => {
      if ('research' in c) {
        const r = runsOf(ids[i], 'research').at(-1)!;
        db().update(runs).set({ outputJson: JSON.stringify(c.research) }).where(eq(runs.id, r.id)).run();
      }
      if (c.override) db().update(jobs).set({ clientOverride: c.override }).where(eq(jobs.id, ids[i])).run();
      if (c.noResearch) db().delete(runs).where(and(eq(runs.jobId, ids[i]), eq(runs.kind, 'research'))).run();
      if (c.readRaw !== undefined) db().update(runs).set({ outputJson: c.readRaw }).where(eq(runs.id, runsOf(ids[i], 'read')[0].id)).run();
    });
    beforeB?.();
    f.of(B, 'read')[0].resolve();
    await flush();
    return { f, s, ids, B, dupOf: s.svc.detail(B).duplicateOf?.id ?? null, kinds: runsOf(B).map((r) => `${r.kind}:${r.state}`) };
  }
  const FULL = ['read:done', 'match:done', 'screen:done', 'research:done', 'score:done'];
  const stripe = { client: { name: 'Stripe', how: 'search' }, facts: [] };

  // PR review round 2: a placeholder with a descriptive tail is checked after the tail is cut, on both branches (I2).
  it('direct "Confidential (Healthcare)" and "Confidential (Fintech)" are not one role, researched or not', async () => {
    const a = await sites([{ post: direct('Confidential (Healthcare)'), noResearch: true }], direct('Confidential (Fintech)'));
    expect([a.dupOf, a.kinds]).toEqual([null, FULL]);
    const res = { client: { name: 'Confidential (Healthcare)', how: 'post' }, companyKey: 'confidential healthcare', facts: [] };
    const b = await sites([{ post: direct('Confidential (Healthcare)'), research: res }], direct('Confidential (Fintech)'));
    expect([b.dupOf, b.kinds]).toEqual([null, FULL]);
  });
  it('an identical direct post with a name tail matches its copy once that copy is researched (client stored raw, how post)', async () => {
    const aws = 'Amazon Web Services (AWS)';
    const t = await sites([{ post: direct(aws), research: { client: { name: aws, how: 'post' }, companyKey: 'amazon web services aws', facts: [] } }], direct(aws));
    expect([t.dupOf, t.kinds]).toEqual([t.ids[0], ['read:done', 'match:done']]);
  });
  it("the new job's own typed client keys it: a Ladders post typed Stripe matches a direct Stripe post; typed Datadog does not", async () => {
    const typeOnB = (name: string) => () => { const b = db().select().from(jobs).all().at(-1)!; db().update(jobs).set({ clientOverride: name }).where(eq(jobs.id, b.id)).run(); };
    const t = await sites([{ post: direct('Stripe') }], LAD, typeOnB('Stripe'));
    expect([t.dupOf, t.kinds]).toEqual([t.ids[0], ['read:done', 'match:done']]);
    const c = await sites([{ post: direct('Stripe') }], LAD, typeOnB('Datadog'));
    expect(c.dupOf).toBeNull();
  });
  // PR review round 3: a typed client's tail is cut, and a typed client beats an old parse's own company.
  it('a Ladders post typed "Stripe (payments)" matches a direct Stripe post', async () => {
    const t = await sites([{ post: direct('Stripe') }], LAD, () => { const b = db().select().from(jobs).all().at(-1)!; db().update(jobs).set({ clientOverride: 'Stripe (payments)' }).where(eq(jobs.id, b.id)).run(); });
    expect(t.dupOf).toBe(t.ids[0]);
  });
  it('an unresearched old-parse job under "Ladders" typed Stripe is matched by a direct Stripe post', async () => {
    const t = await sites([{ post: { companyName: 'Ladders', postedBy: undefined, employer: undefined }, override: 'Stripe', noResearch: true }], direct('Stripe'));
    expect(t.dupOf).toBe(t.ids[0]);
  });

  it('an aggregator post with no employer is not a duplicate of one researched to another client, and is scored', async () => {
    const t = await sites([{ post: LAD, research: stripe }], LAD);
    expect([t.dupOf, t.kinds]).toEqual([null, FULL]);
  });
  it('an aggregator post naming Datadog is not a duplicate of one researched to Stripe; naming Stripe it is', async () => {
    expect((await sites([{ post: LAD, research: stripe }], { ...LAD, employer: 'Datadog' })).dupOf).toBeNull();
    const t = await sites([{ post: LAD, research: stripe }], { ...LAD, employer: 'Stripe' });
    expect(t.dupOf).toBe(t.ids[0]);
  });
  it('a direct Stripe post is a duplicate of a Ladders post researched to Stripe, whatever the stored client\'s tail', async () => {
    const t = await sites([{ post: LAD, research: stripe }], direct('Stripe'));
    expect(t.dupOf).toBe(t.ids[0]);
    const u = await sites([{ post: LAD, research: { ...stripe, client: { name: 'Stripe (a payments company)', how: 'search' } } }], direct('Stripe'));
    expect(u.dupOf).toBe(u.ids[0]);
  });
  it('a client found on a job with Apply anyway flags it but still queues the score', async () => {
    const setB = () => { const b = db().select().from(jobs).all().at(-1)!; db().update(jobs).set({ applyAgainAt: new Date() }).where(eq(jobs.id, b.id)).run(); };
    const t = await sites([{ post: direct('Stripe') }], LAD, setB, { research: { client: { name: 'Stripe', how: 'search' }, facts: [] } });
    expect([db().select().from(jobs).where(eq(jobs.id, t.B)).get()?.duplicateOf, t.kinds]).toEqual([t.ids[0], ['read:done', 'screen:done', 'research:done', 'match:done', 'score:done']]); // flagged, reviewed, not stopped
  });
  it('control: a direct post and a direct post for one company are duplicates', async () => {
    const t = await sites([{ post: direct('Stripe') }], direct('Stripe'));
    expect([t.dupOf === t.ids[0], t.kinds]).toEqual([true, ['read:done', 'match:done']]);
  });
  it('two posts through one poster never match on the poster: a suffixed poster, or a spelling that differs from it', async () => {
    const paren = { companyName: 'Ladders', postedBy: [{ name: 'Ladders (theladders.com)', kind: 'aggregator' }] };
    expect((await sites([{ post: paren }], paren)).dupOf).toBeNull();
    const spelled = { companyName: 'TheLadders', postedBy: [{ name: 'Ladders', kind: 'aggregator' }] };
    expect((await sites([{ post: spelled }], spelled)).dupOf).toBeNull();
  });
  it('research that found no client never matches, on an aggregator post or a direct "Confidential" one', async () => {
    const none = { client: null, facts: [] };
    expect((await sites([{ post: LAD, research: none }], { ...LAD, employer: 'Stripe' })).dupOf).toBeNull();
    expect((await sites([{ post: direct('Confidential'), research: none }], direct('Confidential'))).dupOf).toBeNull();
  });
  it('F1/F2: direct posts name one company by its key, whatever the spelling or legal suffix', async () => {
    const aws = await sites([{ post: direct('Amazon Web Services (AWS)') }], direct('Amazon Web Services (AWS)'));
    expect([aws.dupOf, aws.kinds]).toEqual([aws.ids[0], ['read:done', 'match:done']]);
    const inc = await sites([{ post: direct('Stripe, Inc.') }], direct('Stripe'));
    expect(inc.dupOf).toBe(inc.ids[0]);
    const lad = await sites([{ post: LAD, research: { client: { name: 'Datadog', how: 'search' }, facts: [] } }], direct('Datadog, Inc.'));
    expect(lad.dupOf).toBe(lad.ids[0]);
    const sfx = await sites([{ post: LAD, research: { client: { name: 'Datadog, Inc.', how: 'search' }, facts: [] } }], direct('Datadog'));
    expect(sfx.dupOf).toBe(sfx.ids[0]);
  });
  it('F1/F2 control: direct Stripe and direct Datadog are not duplicates', async () => {
    const t = await sites([{ post: direct('Stripe') }], direct('Datadog'));
    expect([t.dupOf, t.kinds]).toEqual([null, FULL]);
  });
  it('F3: research that found no client stops a pre-branch candidate keying on its own company', async () => {
    const t = await sites([{ post: { companyName: 'Stripe' }, research: { client: null, why: 'no source names the employer' } }], direct('Stripe'));
    expect([t.dupOf, t.kinds]).toEqual([null, FULL]);
  });
  it('the candidate\'s own typed client counts: a Ladders post typed "Stripe", not yet researched, matches a direct Stripe post', async () => {
    const t = await sites([{ post: LAD, override: 'Stripe', noResearch: true }], direct('Stripe'));
    expect(t.dupOf).toBe(t.ids[0]);
  });
  it('a schema-breaking candidate is logged, not silent', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const badParse = JSON.stringify({ companyName: 'Stripe', positionTitle: `Role ${n + 1}`, postedBy: 'x', employer: 5 });
      const t = await sites([{ post: direct('Stripe'), readRaw: badParse }], direct('Stripe'));
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'duplicate-scan', jobId: t.ids[0] }));
    } finally { warn.mockRestore(); }
  });
  it('a pre-branch parse (no postedBy) still matches a direct post by its company and title', async () => {
    const t = await sites([{ post: { companyName: 'Stripe' } }], direct('Stripe'));
    expect(t.dupOf).toBe(t.ids[0]);
  });
  it('a malformed candidate parse does not fail the new job\'s read, and is no match', async () => {
    for (const readRaw of ['not json', 'null']) {
      const t = await sites([{ post: direct('Stripe'), readRaw }], direct('Stripe'));
      expect([t.dupOf, t.kinds]).toEqual([null, FULL]);
    }
  });
  it('a candidate with no key is passed over: the next candidate that matches is chosen', async () => {
    const t = await sites([{ post: LAD }, { post: direct('Stripe') }], { ...LAD, employer: 'Stripe' });
    expect(t.dupOf).toBe(t.ids[1]);
  });
  it('compares titles first: a candidate with another title has its runs never loaded; one with the same title has', async () => {
    const spy = vi.spyOn(PipelineService.prototype as unknown as { jobRuns(id: number): unknown }, 'jobRuns');
    try {
      const other = await sites([{ post: direct('Stripe') }], { ...direct('Stripe'), positionTitle: 'Staff Engineer' }, () => spy.mockClear());
      expect(spy.mock.calls.filter(([id]) => id === other.ids[0])).toHaveLength(0);
      expect(other.dupOf).toBeNull();
      const same = await sites([{ post: direct('Stripe') }], direct('Stripe'), () => spy.mockClear());
      expect(spy.mock.calls.filter(([id]) => id === same.ids[0]).length).toBeGreaterThan(0);
    } finally { spy.mockRestore(); }
  });
  it('a schema-breaking candidate row is no match and does not stop the scan: the next candidate still matches', async () => {
    const badParse = JSON.stringify({ companyName: 'Stripe', positionTitle: `Role ${n + 1}`, postedBy: 'x', employer: 5 });
    const nameless = { client: { how: 'search' }, facts: [] }; // research client with no name
    const t = await sites([{ post: direct('Stripe'), readRaw: badParse }, { post: LAD, research: nameless }, { post: direct('Stripe') }], direct('Stripe'));
    expect([t.dupOf, t.kinds]).toEqual([t.ids[2], ['read:done', 'match:done']]);
  });
  it('research since the read keys the role; a re-read after it drops that research\'s client from the key', async () => {
    const t = await sites([{ post: LAD, research: stripe }], direct('Stripe'), () => {
      const A = Math.max(...db().select().from(jobs).all().map((j) => j.id)) - 1;
      db().insert(runs).values({ ...runsOf(A, 'read')[0], id: undefined, state: 'done' } as never).run();
    });
    expect(t.dupOf).toBeNull();
  });
  it('a direct post with a generic name ("Confidential") never keys on it; two direct Stripe posts still match', async () => {
    const c = await sites([{ post: direct('Confidential') }], direct('Confidential'));
    expect([c.dupOf, c.kinds]).toEqual([null, FULL]);
    const s = await sites([{ post: direct('Stripe') }], direct('Stripe'));
    expect(s.dupOf).toBe(s.ids[0]);
  });
});

describe('same role once research finds the client', () => {
  let n = 0;
  let failRefresh = false; // B's research refreshes fail (for good: unknown, twice)
  beforeEach(() => { failRefresh = false; });
  const LAD = { companyName: 'Ladders', postedBy: [{ name: 'Ladders', kind: 'aggregator' }] };
  const found = (name: string) => ({ client: { name, how: 'search', sure: 'high' }, companyKey: name.toLowerCase(), facts: [] });
  const TRASE = found('Trase Systems');
  /** Each candidate is read, researched (its stored research replaced by `research`) and set to `status`; then B's read, held until
   * then, finishes, and B's research returns `bResearch`. */
  async function afterSearch(cands: { post: object; research?: unknown; status?: string }[], bPost: object, bResearch: unknown, beforeB?: (ids: number[], B: number) => void) {
    n++;
    const roles: Record<number, object> = {};
    const out: Partial<Record<RunKind, unknown>> = {};
    let B = 0;
    const f = fakes(
      (r) => (r.jobId === B && r.kind === 'read' ? 'hold' : r.jobId === B && r.intent === 'refresh' && failRefresh ? err('unknown', 'boom') : 'ok'),
      out, (r) => ({ ...postOf(r), positionTitle: `Forward Deployed Engineer ${n}`, ...roles[r.jobId] }),
    );
    const s = system(f);
    const ids = mkJobs(s.svc, cands.length + 1);
    B = ids[cands.length];
    cands.forEach((c, i) => (roles[ids[i]] = c.post));
    roles[B] = bPost;
    s.start();
    await flush();
    cands.forEach((c, i) => {
      if (c.research) db().update(runs).set({ outputJson: JSON.stringify(c.research) }).where(eq(runs.id, runsOf(ids[i], 'research').at(-1)!.id)).run();
      if (c.status) db().update(jobs).set({ status: c.status as never }).where(eq(jobs.id, ids[i])).run();
    });
    beforeB?.(ids, B);
    out.research = bResearch;
    f.of(B, 'read')[0].resolve();
    await flush();
    const kinds = () => runsOf(B).map((r) => `${r.kind}:${r.state}`);
    return { f, s, ids, B, out, kinds, flag: () => db().select().from(jobs).where(eq(jobs.id, B)).get()?.duplicateOf ?? null };
  }
  const FULL = ['read:done', 'match:done', 'screen:done', 'research:done', 'score:done'];
  const STOPPED = ['read:done', 'match:done', 'screen:done', 'research:done', 'match:done']; // the research's client check queues its own review
  const REVIEWED = ['read:done', 'match:done', 'screen:done', 'research:done', 'match:done', 'score:done']; // STOPPED, then "Not a duplicate" carries on to the score

  it('M1: a Ladders post with no employer whose search finds Trase Systems is flagged as the Applied Trase job, and not scored', async () => {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, TRASE);
    const A = t.ids[0];
    expect([t.flag(), t.kinds()]).toEqual([A, STOPPED]);
    expect(t.f.of(t.B, 'score')).toEqual([]);
    const b = t.s.svc.list().jobs.find((j) => j.id === t.B);
    expect(b).toMatchObject({ status: 'initialized', score: null, company: 'Trase Systems', duplicateOf: { id: A, company: 'Trase Systems' } });
    expect(b?.progress).toBeUndefined();
    expect(b?.error).toBeUndefined();
  });
  it('a reused company record with a client still checks', async () => {
    const reused = { client: TRASE.client, companyKey: TRASE.companyKey };
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, reused);
    expect([t.flag(), t.kinds()]).toEqual([t.ids[0], STOPPED]);
  });
  it('after "Not a duplicate" of that job before the search, the new post is not flagged, and is scored', async () => {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, TRASE, ([A], B) => {
      db().update(jobs).set({ notDuplicates: [A] }).where(eq(jobs.id, B)).run();
    });
    expect([t.flag(), t.kinds()]).toEqual([null, FULL]);
  });
  it('a search that finds a different client is not flagged, and is scored', async () => {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, found('Datadog'));
    expect([t.flag(), t.kinds()]).toEqual([null, FULL]);
  });
  it('a search that finds no client is not flagged, and is scored', async () => {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, { client: null, why: 'no source names it' });
    expect([t.flag(), t.kinds()]).toEqual([null, FULL]);
  });
  it('two candidates, only the second a match once researched: the second is chosen', async () => {
    const t = await afterSearch([{ post: LAD, research: found('Datadog') }, { post: LAD, research: TRASE }], LAD, TRASE);
    expect(t.flag()).toBe(t.ids[1]);
  });
  it('a job flagged at read keeps its flag when research is forced on it, even if the search finds another match', async () => {
    const t = await afterSearch([{ post: { companyName: 'Trase Systems', postedBy: [] } }, { post: LAD, research: found('Datadog') }], { ...LAD, employer: 'Trase Systems' }, found('Datadog'));
    expect([t.flag(), t.kinds()]).toEqual([t.ids[0], ['read:done', 'match:done']]);
    t.s.svc.run(t.B, 'research');
    await flush();
    expect(t.flag()).toBe(t.ids[0]);
    expect(t.kinds()).toEqual(['read:done', 'match:done', 'research:done']);
  });
  it('"Not a duplicate" on a job flagged after research carries on to the score alone; the flag is not set again', async () => {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, TRASE);
    t.s.svc.notDuplicate(t.B);
    await flush();
    expect([t.flag(), t.kinds()]).toEqual([null, REVIEWED]);
    expect(t.f.of(t.B, 'screen')).toHaveLength(1);
    expect(t.s.svc.detail(t.B).duplicateOf).toBeNull();
  });
  const ageResearch = () => db().update(runs).set({ finishedAt: new Date(Date.now() - 40 * 86_400_000) }).where(eq(runs.kind, 'research')).run();
  it('opening a job flagged after research, its research stale, starts no automatic refresh: it stays flagged and unscored', async () => {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, TRASE);
    ageResearch();
    t.s.svc.run(t.B, 'research', false, { intent: 'stale' });
    await flush();
    expect([t.flag(), t.kinds()]).toEqual([t.ids[0], STOPPED]);
    expect(t.s.svc.detail(t.B).duplicateOf?.id).toBe(t.ids[0]);
  });
  it('an explicit Re-run research on a job flagged after research finishes and stays stopped', async () => {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, TRASE);
    ageResearch();
    expect(() => t.s.svc.run(t.B, 'research')).not.toThrow();
    await flush();
    expect([t.flag(), t.kinds()]).toEqual([t.ids[0], [...STOPPED, 'research:done']]);
  });
  it('a quick check is refused while the duplicate note shows, so the job never sticks with the note hidden and nothing scored', async () => {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, TRASE);
    expect(() => t.s.svc.run(t.B, 'screen')).toThrow('Answer Same or Different first, or Re-apply.');
    await flush();
    expect(t.kinds()).toEqual(STOPPED);
    expect(t.s.svc.detail(t.B).duplicateOf?.id).toBe(t.ids[0]);
    t.s.svc.notDuplicate(t.B);
    await flush();
    expect(t.kinds()).toEqual(REVIEWED);
  });
  it('a research refresh on a job already on the board is never flagged at the research step', async () => {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, found('Datadog'));
    expect([t.flag(), t.kinds()]).toEqual([null, FULL]);
    t.out.research = TRASE;
    t.s.svc.run(t.B, 'research', false, { intent: 'refresh' });
    await flush();
    expect([t.flag(), t.kinds()]).toEqual([null, [...FULL, 'research:done', 'score:done']]);
  });
  /** B flagged after research, then a user Refresh of its company that fails for good. */
  async function failedRefresh() {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, TRASE);
    failRefresh = true;
    t.s.svc.run(t.B, 'research', false, { intent: 'refresh' });
    await flush();
    expect(t.kinds()).toEqual([...STOPPED, 'research:failed']);
    return t;
  }
  it('a failed Refresh on a job flagged after research keeps the note, and the Company section its Refresh failed', async () => {
    const t = await failedRefresh();
    const b = t.s.svc.detail(t.B);
    expect(b).toMatchObject({ status: 'initialized', score: null, duplicateOf: { id: t.ids[0] } });
    expect(b.error).toBeUndefined();
    expect(b.companyResearch?.refreshError).toBeDefined();
    expect(t.s.svc.list().jobs.find((j) => j.id === t.B)?.duplicateOf?.id).toBe(t.ids[0]);
  });
  it('"Not a duplicate" after a failed Refresh carries on to the score alone', async () => {
    const t = await failedRefresh();
    t.s.svc.notDuplicate(t.B);
    await flush();
    expect([t.flag(), t.kinds()]).toEqual([null, [...STOPPED, 'research:failed', 'score:done']]);
  });
  it('after a failed Refresh, the job stays flagged when the other job leaves the board', async () => {
    const t = await failedRefresh();
    t.s.svc.patch(t.ids[0], { archived: true });
    await flush();
    expect(t.kinds()).toEqual([...STOPPED, 'research:failed']);
  });
  it('a job flagged after research stays flagged when the other job leaves the board', async () => {
    const t = await afterSearch([{ post: LAD, research: TRASE, status: 'applied' }], LAD, TRASE);
    t.s.svc.patch(t.ids[0], { archived: true });
    await flush();
    expect(t.kinds()).toEqual(STOPPED);
    expect(t.f.of(t.B, 'research')).toHaveLength(1);
  });
});

describe('I13 a LinkedIn read that fails to navigate', () => {
  it('stores and shows plain wording (m5): the Playwright error text (URL, query) never reaches the run row', async () => {
    const goto = () => Promise.reject(new Error('page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:3530/x?token=SECRET-QUERY\nCall log:\n  - navigating to "http://127.0.0.1:3530/x?token=SECRET-QUERY"'));
    const page = { goto, close: async () => undefined };
    const lane = { withNavigation: (fn: (m: () => void) => Promise<unknown>) => fn(() => undefined) } as unknown as LinkedinLane;
    const browser = new LinkedinBrowser({ home, lane, launch: async () => ({ on: () => undefined, cookies: async () => [], newPage: async () => page }) as never, userAgent: async () => 'Chrome/1' });
    const thrown = await browser.read('https://www.linkedin.com/jobs/view/1', new AbortController().signal).catch((e: unknown) => e);
    const f = fakes(() => thrown as Error);
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    const [row] = runsOf(A, 'read');
    expect(row).toMatchObject({ state: 'failed', errorKind: 'unknown' });
    expect(row.error).toContain("Couldn't open that link: the site refused the connection.");
    expect(row.error).not.toContain('net::');
    expect(JSON.stringify([row, s.svc.list().jobs[0].error])).not.toContain('SECRET');
  });
});

describe('company research in the queue', () => {
  const hit = { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe' };
  const record = { ...hit, facts: [] };

  it('enqueue stores the refresh intent on the new row; a plain enqueue stores none', () => {
    const s = system(fakes());
    const [A] = mkJobs(s.svc, 1);
    const refresh = s.pipe.enqueue(A, 'research', undefined, 'refresh');
    const plain = s.pipe.enqueue(A, 'score');
    expect(db().select().from(runs).where(eq(runs.id, refresh)).get()).toMatchObject({ kind: 'research', intent: 'refresh' });
    expect(db().select().from(runs).where(eq(runs.id, plain)).get()).toMatchObject({ kind: 'score', intent: null });
  });

  it.each([
    ['a handler that returns no model leaves the probe waiting', {}, 1],
    ['a search followed by a cache hit ends it', { model: 'fake' }, 2],
  ])('I4: %s', async (_l, model, want) => {
    const f = fakes((r) => (r.jobId === 1 ? 'ok' : 'hold'));
    const s = system(f);
    mkJobs(s.svc, 1);
    s.start();
    await flush();
    s.pipe.pauseAi('ai_quota', 'limit');
    const [B, C] = mkJobs(s.svc, 2);
    const held = f.handlers.research; // B's and C's research hold
    f.handlers.research = (run, ctx) => (run.jobId === 1 ? Promise.resolve({ output: hit, ...model }) : held(run, ctx));
    s.svc.run(1, 'research');
    for (const id of [B, C]) {
      db().update(runs).set({ state: 'done', outputJson: JSON.stringify(OUT.read) }).where(eq(runs.jobId, id)).run();
      db().insert(runs).values({ jobId: id, kind: 'research', state: 'queued', attempts: 0, createdAt: new Date() }).run();
    }
    s.pipe.resumeAi();
    await flush();
    expect(runsOf(1, 'research').at(-1)).toMatchObject({ state: 'done', outputJson: JSON.stringify(hit) });
    expect(f.held().map((c) => c.run.kind)).toEqual(Array(want).fill('research')); // B's research alone is the probe, or B and C
  });

  it('I1: a research superseded mid-call that resolves late is not the record', async () => {
    const f = fakes((r) => (r.kind === 'research' ? 'hold' : 'ok'), { research: record });
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    const [first] = f.of(A, 'research');
    s.svc.run(A, 'research');
    await flush();
    first.resolve(); // lands after it was superseded
    await flush();
    expect(runsOf(A, 'research')[0]).toMatchObject({ id: first.run.id, state: 'superseded', outputJson: null });
    expect(companyRecord(handle, 'stripe')).toBeUndefined();
    const second = f.of(A, 'research')[1];
    second.resolve();
    await flush();
    expect(companyRecord(handle, 'stripe')?.id).toBe(second.run.id);
  });

  it('I1: a failed refresh is not the record, and both its attempts ran as a refresh', async () => {
    const f = fakes((r) => (r.kind === 'research' && r.intent === 'refresh' ? err('unknown', 'boom') : 'ok'), { research: record });
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    const good = runsOf(A, 'research')[0];
    s.pipe.enqueue(A, 'research', undefined, 'refresh');
    await flush();
    expect(runsOf(A, 'research').at(-1)).toMatchObject({ state: 'failed', attempts: 2, intent: 'refresh' });
    expect(f.of(A, 'research').slice(1).map((c) => c.run.intent)).toEqual(['refresh', 'refresh']);
    expect(companyRecord(handle, 'stripe')?.id).toBe(good.id);
  });
});

describe('company research: a covered refresh failure (I12, I14) and Restore (I8)', () => {
  const rec = { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe', facts: [] };
  const hit = { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe' };
  const refreshFails = (r: RunRow): Behaviour => (r.kind === 'research' && r.intent === 'refresh' ? err('unknown', 'boom') : 'ok');
  const refresh = (s: ReturnType<typeof system>, id: number) => s.svc.run(id, 'research', false, { intent: 'refresh' });
  const summary = (s: ReturnType<typeof system>, id: number) => s.svc.list().jobs.find((j) => j.id === id)!;
  /** Flushes, then settles every aborted held call as a real handler does on abort (freeing its AI slot), and flushes again. */
  const cut = async (f: ReturnType<typeof fakes>) => {
    await flush();
    for (const c of f.held().filter((x) => x.signal.aborted)) c.reject(c.signal.reason);
    await flush();
  };

  it.each([
    ['own record', rec],
    ['a record reused from another job', hit],
    ['old shape', { facts: [] }],
  ])('I12 covered (%s): Re-score runs, no generic error', async (_l, research) => {
    const f = fakes(refreshFails, { research });
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    s.start();
    await cut(f);
    refresh(s, A);
    await cut(f);
    expect(runsOf(A, 'research').at(-1)).toMatchObject({ state: 'failed', attempts: 2, intent: 'refresh' });
    s.svc.run(A, 'score');
    await cut(f);
    expect(runsOf(A, 'score').map((r) => r.state)).toEqual(['done', 'done']);
    expect(summary(s, A).error).toBeUndefined();
    expect(runsOf(B, 'research').map((r) => r.state)).toEqual(['done']); // the other job is untouched
  });

  it('I12: a live refresh is not a covered failure: a Re-score waits for it', async () => {
    let hold = false;
    const f = fakes((r) => (r.kind === 'research' && hold ? 'hold' : 'ok'), { research: rec });
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await cut(f);
    hold = true;
    refresh(s, A);
    await cut(f);
    s.pipe.enqueue(A, 'score'); // a queued score, as a profile edit's re-score leaves it (a request finds the refresh live and adds nothing)
    await cut(f);
    expect(runsOf(A, 'score').at(-1)).toMatchObject({ state: 'queued' });
    f.held()[0].resolve();
    await cut(f);
    const [research, score] = [runsOf(A, 'research').at(-1)!, runsOf(A, 'score').at(-1)!];
    expect([research.state, score.state]).toEqual(['done', 'done']);
    expect(score.startedAt!.getTime()).toBeGreaterThanOrEqual(research.finishedAt!.getTime());
  });

  it.each([
    ['a plain research (Search again)', (s: ReturnType<typeof system>, id: number) => s.svc.run(id, 'research')],
    ['a typed-name research', (s: ReturnType<typeof system>, id: number) => s.svc.run(id, 'research', false, { client: 'Turing' })],
  ])('not covered: %s that fails blocks the score; the other job is untouched', async (_l, again) => {
    let fail = false;
    const f = fakes((r) => (fail && r.kind === 'research' ? err('unknown', 'boom') : 'ok'), { research: rec });
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    s.start();
    await cut(f);
    fail = true;
    again(s, A);
    await cut(f);
    expect(runsOf(A, 'research').at(-1)).toMatchObject({ state: 'failed', intent: null });
    s.svc.run(A, 'score');
    await cut(f);
    expect(runsOf(A, 'score').at(-1)).toMatchObject({ state: 'failed', errorKind: 'blocked' });
    expect(summary(s, A).error).toMatchObject({ run: 'research', message: 'boom' });
    expect(runsOf(B).map((r) => `${r.kind}:${r.state}`)).toEqual(['read:done', 'match:done', 'screen:done', 'research:done', 'score:done']);
  });

  it('I12 not covered: after a re-read with no research since, the failed refresh blocks the score', async () => {
    const f = fakes(refreshFails, { research: rec });
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await cut(f);
    db().insert(runs).values({ jobId: A, kind: 'read', state: 'done', outputJson: JSON.stringify(OUT.read), attempts: 1, createdAt: new Date() }).run();
    refresh(s, A);
    await cut(f);
    s.svc.run(A, 'score');
    await cut(f);
    expect(runsOf(A, 'score').at(-1)).toMatchObject({ state: 'failed', errorKind: 'blocked' });
    expect(summary(s, A).error).toMatchObject({ run: 'research', message: 'boom' });
  });

  it('I14: a refresh that cuts a running score and fails twice re-queues the score, which completes; another job is untouched', async () => {
    let holdScore = false;
    const f = fakes((r) => (r.kind === 'score' && holdScore ? 'hold' : refreshFails(r)), { research: rec });
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    s.start();
    await cut(f);
    holdScore = true;
    s.svc.run(A, 'score');
    s.svc.run(B, 'score');
    await cut(f);
    holdScore = false;
    refresh(s, A);
    await cut(f);
    const failed = runsOf(A, 'research').at(-1)!;
    expect(failed).toMatchObject({ state: 'failed', intent: 'refresh' });
    const scores = runsOf(A, 'score');
    expect(scores.map((r) => r.state)).toEqual(['done', 'superseded', 'done']);
    expect(scores[2].id).toBeGreaterThan(failed.id);
    expect(runsOf(B, 'score').map((r) => r.state)).toEqual(['done', 'running']);
  });

  it('I14 not: a plain research that cuts a running score and fails leaves the score cut', async () => {
    let holdScore = false;
    let researchFails = false;
    const f = fakes((r) => (r.kind === 'score' && holdScore ? 'hold' : r.kind === 'research' && researchFails ? err('unknown') : 'ok'), { research: rec });
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await cut(f);
    holdScore = true;
    s.svc.run(A, 'score');
    await cut(f);
    researchFails = true;
    s.svc.run(A, 'research');
    await cut(f);
    expect(runsOf(A, 'research').at(-1)).toMatchObject({ state: 'failed', intent: null });
    expect(runsOf(A, 'score').map((r) => r.state)).toEqual(['done', 'superseded']);
  });

  it('I14 not: a read that fails for good while a covered failure stands queues no score', async () => {
    let holdScore = false;
    let readFails = false;
    const f = fakes((r) => (r.kind === 'score' && holdScore ? 'hold' : r.kind === 'read' && readFails ? err('unknown') : refreshFails(r)), { research: rec });
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await cut(f);
    refresh(s, A);
    await cut(f);
    holdScore = true;
    s.svc.run(A, 'score');
    await cut(f);
    readFails = true;
    s.svc.run(A, 'read');
    await cut(f);
    expect(runsOf(A, 'read').at(-1)).toMatchObject({ state: 'failed' });
    expect(runsOf(A, 'score').map((r) => r.state)).toEqual(['done', 'superseded']);
  });

  describe('I14 at boot: a covered refresh the boot rule fails re-queues the score it cut (real restarts)', () => {
    /** Two jobs ingested, both scores live; a Refresh cuts A's. With `both` a Refresh cuts B's too, else a plain research does (two AI slots). */
    const scenario = async (transient: boolean, both: boolean) => {
      let phase: 'ingest' | 'hold' = 'ingest';
      const errs = new Map<number, number>();
      const beh = (r: RunRow): Behaviour => {
        if (phase === 'ingest') return 'ok';
        if (r.kind === 'score') return 'hold';
        if (r.kind !== 'research') return 'ok';
        const n = (errs.get(r.jobId) ?? 0) + 1;
        errs.set(r.jobId, n);
        return transient && n === 1 ? err('unknown', 'boom') : 'hold';
      };
      const f1 = fakes(beh, { research: rec });
      const s1 = system(f1);
      const [A, B] = mkJobs(s1.svc, 2);
      s1.start();
      await cut(f1);
      phase = 'hold';
      const refreshed = both ? [A, B] : [A];
      for (const id of [A, B]) s1.svc.run(id, 'score');
      await cut(f1);
      for (const id of refreshed) refresh(s1, id);
      if (!both) s1.svc.run(B, 'research'); // a plain research: no cover, its cut score stays cut
      await cut(f1);
      if (!transient) { // restart 1: attempt 1 is re-queued and claimed again as attempt 2
        s1.pipe.stop();
        await cut(f1);
        const s2 = system(fakes(beh, { research: rec }));
        s2.start();
        await flush();
      }
      // A restart probes with one AI call, so after restart 1 only A's research is claimed again.
      for (const id of transient ? [A, B] : [A]) expect(runsOf(id, 'research').at(-1)).toMatchObject({ state: 'running', attempts: 2 });
      for (const p of started) p.stop();
      await flush();
      const f3 = fakes(() => 'ok', { research: rec });
      const s3 = system(f3); // the last restart: the boot rule fails attempt 2 as interrupted
      s3.start();
      await cut(f3);
      return { A, B, refreshed, s3 };
    };

    it.each([['two restarts mid-refresh', false], ['a transient error then one restart', true]])('%s: the cut score is re-queued and the job ends scored', async (_l, transient) => {
      const { A, B, s3 } = await scenario(transient, false);
      expect(runsOf(A, 'research').at(-1)).toMatchObject({ state: 'failed', errorKind: 'interrupted', intent: 'refresh' });
      expect(runsOf(A, 'score').map((r) => r.state)).toEqual(['done', 'superseded', 'done']);
      expect(summary(s3, A).score).not.toBeNull();
      if (transient) { // control: a plain research is not covered, so the boot rule leaves its cut score cut
        expect(runsOf(B, 'research').at(-1)).toMatchObject({ state: 'failed', errorKind: 'interrupted', intent: null });
        expect(runsOf(B, 'score').map((r) => r.state)).toEqual(['done', 'superseded']);
      }
    });

    it('two jobs, each with a cut score: both are re-queued', async () => {
      const { refreshed } = await scenario(true, true);
      expect(refreshed).toHaveLength(2);
      for (const id of refreshed) {
        expect(runsOf(id, 'research').at(-1)).toMatchObject({ state: 'failed', errorKind: 'interrupted', intent: 'refresh' });
        expect(runsOf(id, 'score').map((r) => r.state)).toEqual(['done', 'superseded', 'done']);
      }
    });
  });

  it('I8: Archive mid-refresh then Restore re-runs the research as a refresh; a cut plain research stays plain', async () => {
    let hold = false;
    const f = fakes((r) => (r.kind === 'research' && hold ? 'hold' : 'ok'), { research: rec });
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await cut(f);
    hold = true;
    const [B] = mkJobs(s.svc, 1); // its first research holds
    await cut(f);
    refresh(s, A);
    await cut(f);
    hold = false;
    await cut(f);
    for (const id of [A, B]) s.svc.patch(id, { archived: true });
    await cut(f);
    for (const id of [A, B]) s.svc.patch(id, { archived: false });
    await cut(f);
    expect(runsOf(A, 'research').map((r) => [r.state, r.intent])).toEqual([['done', null], ['superseded', 'refresh'], ['done', 'refresh']]);
    expect(runsOf(B, 'research').map((r) => [r.state, r.intent])).toEqual([['superseded', null], ['done', null]]);
  });
});

describe('hasQueued (the shell stays awake while a run waits to be claimed)', () => {
  it('is true in the LinkedIn pacing gap: the gate refuses canStart, a run is queued, nothing is in flight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const lane = new LinkedinLane(() => Date.now(), () => 0);
      const ids: number[] = [];
      const f = fakes((r) => { if (r.kind === 'read' && ids.includes(r.jobId)) lane.hold('nav')({ stamp: true }); return 'ok'; }); // the real reader stamps at its goto
      const s = system(f, { gate: lane });
      mkJobs(s.svc, 1); s.start(); await flush();
      vi.setSystemTime(Date.now() + 31_000);
      ids.push(...s.svc.create(Array.from({ length: 3 }, (_, i) => `https://www.linkedin.com/jobs/view/${900 + i}/`), false).created.map((c) => c.id));
      s.pipe.tick(); await flush();
      expect(lane.canStart(Date.now())).toBe(false);
      expect(s.pipe.state().inFlightAi).toBe(0);
      expect(ids.flatMap((id) => runsOf(id, 'read')).some((r) => r.state === 'queued')).toBe(true);
      expect(s.pipe.hasQueued()).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('is false when nothing is queued, and false while Claude is paused', async () => {
    const f = fakes();
    const s = system(f);
    s.start(); await flush();
    expect(s.pipe.hasQueued()).toBe(false);
    s.pipe.pauseAi('ai_auth', 'x');
    mkJobs(s.svc, 1); await flush();
    expect(db().select().from(runs).all().some((r) => r.state === 'queued')).toBe(true);
    expect(s.pipe.hasQueued()).toBe(false);
  });
});

describe('flagExact: every exact copy flag queues a review of that original', () => {
  const kinds = (id: number) => runsOf(id).map((r) => `${r.kind}:${r.state}`);
  const dupOf = (id: number) => db().select().from(jobs).where(eq(jobs.id, id)).get()?.duplicateOf ?? null;
  /** n jobs that are one role; the judge calls of the newest job wait for `release()`, every other call answers at once. */
  function sameRole(n: number) {
    const gate = new Map<number, () => void>();
    const held: number[] = [];
    const asked: [number, number | null][] = []; // [job, the original it was flagged against when its judge was called]
    const f = fakes(undefined, {}, (r) => ({ ...postOf(r), companyName: 'Acme, Inc.', positionTitle: 'Senior Engineer' }),
      (r) => { asked.push([r.jobId, dupOf(r.jobId)]); return held.includes(r.jobId) ? new Promise((res) => gate.set(r.jobId, () => res(OUT.match))) : OUT.match; });
    const s = system(f);
    const ids = mkJobs(s.svc, n);
    held.push(ids[n - 1]);
    return { f, s, ids, asked, release: () => gate.get(ids[n - 1])?.() };
  }

  it('only flagExact, the judge write, the exact check\'s clear, the answers (Same, Different, their Undos), a folded copy\'s Different job and its Undo, and a copy\'s return write duplicate_of in production code', () => {
    const hits = execFileSync('git', ['grep', '-n', '-E', 'duplicateOf: original|set\\(\\{ duplicateOf', '--', '.', ':!*.spec.ts', ':!*test-helpers.ts'], { encoding: 'utf8', cwd: join(__dirname, '..') })
      .trim().split('\n').map((l) => l.replace(/^[^:]+:\d+:\s*/, ''));
    expect(hits.map((h) => ['duplicateOf: original', 'duplicateOf: fid', 'duplicateOf: flag?.id', 'duplicateOf: flag', 'duplicateOf: target', 'duplicateOf: other', 'duplicateOf: asked[0]?.id', 'duplicateOf: to', 'duplicateOf: null', 'duplicateOf: u.of'].find((k) => h.includes(k)))).toEqual(['duplicateOf: other', 'duplicateOf: flag?.id', 'duplicateOf: flag', 'duplicateOf: asked[0]?.id', 'duplicateOf: to', 'duplicateOf: target', 'duplicateOf: flag', 'duplicateOf: null', 'duplicateOf: u.of', 'duplicateOf: flag?.id', 'duplicateOf: original', 'duplicateOf: flag', 'duplicateOf: fid']);
  });

  it('a read that finds an exact copy flags it and queues one match; no screen is queued', async () => {
    const { s, ids: [A, B], asked } = sameRole(2);
    s.start();
    await flush();
    expect([dupOf(B), kinds(B)]).toEqual([A, ['read:done', 'match:running']]);
    expect(asked.filter(([j]) => j === B)).toEqual([[B, A]]);
  });

  it('a hand-added job flagged as an exact copy queues no review', async () => {
    const { s, ids: [A, B] } = sameRole(2);
    db().update(jobs).set({ byHand: true }).where(eq(jobs.id, B)).run();
    s.start();
    await flush();
    expect([dupOf(B), kinds(B)]).toEqual([A, ['read:done']]);
  });

  it('a re-read that keeps a flag the judge set queues no new review', async () => {
    const f = fakes(undefined, {}, (r) => ({ ...postOf(r), companyName: 'Acme, Inc.', positionTitle: r.jobId === 1 ? 'Senior Engineer' : 'Platform Engineer' }),
      (r) => (r.jobId === 2 ? { copyOf: 1, checked: [1], failed: false } : OUT.match)); // the titles differ: only the judge flags job 2
    const s = system(f);
    const [A, B] = mkJobs(s.svc, 2);
    s.start();
    await flush();
    expect([dupOf(B), kinds(B)]).toEqual([A, ['read:done', 'match:done']]);
    s.svc.run(B, 'read');
    await flush();
    expect([dupOf(B), kinds(B)]).toEqual([A, ['read:done', 'match:done', 'read:done']]);
  });

  it('"Not the same job" while the review is live leaves it running and queues none', async () => {
    const { s, ids: [A, , B], release, asked } = sameRole(3);
    s.start();
    await flush();
    expect(dupOf(B)).toBe(A);
    expect(kinds(B)).toEqual(['read:done', 'match:running']); // the review of A is out
    s.svc.notDuplicate(B);
    await flush();
    expect(kinds(B)).toEqual(['read:done', 'match:running']);
    release();
    await flush();
    expect(kinds(B).slice(0, 3)).toEqual(['read:done', 'match:done', 'screen:done']);
    expect(asked.filter(([j]) => j === B)).toEqual([[B, A]]);
  });
});

describe('a match with no flag and a look left unchecked', () => {
  it.each([['failed', true], ['said different', false]])('the judge %s: stored failed %s, and the job goes on', async (_n, failed) => {
    let A = 0;
    const f = fakes(undefined, {}, undefined, (r) => (r.jobId === A ? OUT.match : { copyOf: null, checked: [A], failed }));
    const s = system(f);
    const [a, B] = mkJobs(s.svc, 2);
    A = a;
    s.start();
    await flush();
    s.svc.run(B, 'match');
    await flush();
    const out = JSON.parse(runsOf(B, 'match').at(-1)!.outputJson!);
    expect([out.failed, out.looks.length, statusOf(B)]).toEqual([failed, 1, 'ingested']);
  });
});
