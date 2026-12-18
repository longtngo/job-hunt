import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { ErrorKind, type RunKind, type ScoreOutput } from '@jh/shared';
import { openDb, type DbHandle } from '../db/db';
import { jobs, runs } from '../db/schema';
import type { Enqueuer } from './enqueuer';
import type { Classify } from '../pipeline/pipeline.service';
import { JobsService, newestDone } from './jobs.service';
import { out } from '../learning/state';

export interface Fixture {
  home: string;
  handle: DbHandle;
  calls: { jobId: number; kind: RunKind; roundId?: number; intent?: 'refresh' | 'resume' }[];
  /** Job ids the enqueuer was told to cancel (archive). */
  cancelled: number[];
  /** Job ids the enqueuer was told to resume (restore). */
  resumed: number[];
  clock: { t: number };
  /** Calls the hooks the service registered through `onScoreDone`, as a finished score run would. A score whose done run is not the
   * newest is seeded first, as the queue leaves it: auto-dismiss reads the score from the job's runs. */
  scoreDone(jobId: number, score: number | null): void;
  enq: Enqueuer;
  svc: JobsService;
  cleanup(): void;
}

export async function makeFixture(): Promise<Fixture> {
  const home = mkdtempSync(join(tmpdir(), 'jh-jobs-'));
  const handle = await openDb(home);
  const calls: Fixture['calls'] = [];
  const cancelled: number[] = [];
  const resumed: number[] = [];
  const hooks: ((jobId: number, score: number | null) => void)[] = [];
  const enq: Enqueuer = {
    enqueue: (jobId, kind, roundId, intent) => calls.push({ jobId, kind, roundId, ...(intent && { intent }) }),
    flagExact: (tx, jobId, original) => {
      const j = tx.update(jobs).set({ duplicateOf: original }).where(eq(jobs.id, jobId)).returning({ byHand: jobs.byHand }).get();
      if (j && !j.byHand) calls.push({ jobId, kind: 'match' });
    },
    cancelJob: (jobId) => void cancelled.push(jobId),
    resumeJob: (jobId) => void resumed.push(jobId),
    onScoreDone: (fn) => void hooks.push(fn),
    onDupMove: () => undefined,
    state: () => ({}),
    waiting: () => undefined,
  };
  const clock = { t: 1_700_000_000_000 };
  const svc = new JobsService(handle, enq, () => clock.t);
  svc.onModuleInit();
  // A move into Snoozed gets a wake time an hour out unless the test says otherwise; 'in', not `=== undefined`, so a test can pass `{ snoozeUntil: undefined }` to send none.
  const setStatus = svc.setStatus.bind(svc);
  svc.setStatus = (id, to, by, o = {}) => setStatus(id, to, by, to === 'snoozed' && !('snoozeUntil' in o) ? { ...o, snoozeUntil: new Date(clock.t + 3_600_000).toISOString() } : o);
  const f: Fixture = {
    home, handle, calls, cancelled, resumed, clock, enq, svc,
    scoreDone(jobId, score) {
      const last = newestDone(handle.db.select().from(runs).where(eq(runs.jobId, jobId)).orderBy(asc(runs.id)).all(), 'score');
      if (score !== null && out<ScoreOutput>(last)?.score !== score) seedRun(f, { jobId, kind: 'score', state: 'done', output: scoreOut(score) });
      hooks.forEach((fn) => fn(jobId, score));
    },
    cleanup() {
      handle.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
  return f;
}

/** A score run's output with the given score (and, when given, the AI's breakdown). */
export const scoreOut = (score: number, breakdown?: Record<string, number>) => ({ score, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], ...(breakdown && { breakdown }) });

export function seedRun(
  f: Fixture,
  v: { jobId: number; kind: RunKind; state: string; output?: unknown; errorKind?: string; error?: string; profileVersion?: number; startedAt?: number; finishedAt?: number; intent?: 'refresh'; outputRaw?: string },
) {
  // A done row started and finished (at the fixture clock unless given): the company record is ordered and dated by these.
  const at = (t: number | undefined) => (t === undefined ? (v.state === 'done' ? new Date(f.clock.t) : null) : new Date(t));
  f.handle.db
    .insert(runs)
    .values({
      jobId: v.jobId, kind: v.kind, state: v.state, outputJson: v.outputRaw ?? (v.output === undefined ? null : JSON.stringify(v.output)),
      errorKind: v.errorKind ?? null, error: v.error ?? null, profileVersion: v.profileVersion ?? null, createdAt: new Date(f.clock.t),
      startedAt: at(v.startedAt), finishedAt: at(v.finishedAt), intent: v.intent ?? null,
    })
    .run();
}

/** Spec-only classifier: trusts a string `kind` on the error only when it is a known kind. */
export const defaultClassify: Classify = (err) => {
  const k = (err as { kind?: unknown } | null)?.kind;
  return ErrorKind.safeParse(k).success ? (k as ErrorKind) : 'unknown';
};
