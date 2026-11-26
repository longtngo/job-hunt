import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ErrorKind, type RunKind } from '@jh/shared';
import { openDb, type DbHandle } from '../db/db';
import { runs } from '../db/schema';
import type { Enqueuer } from './enqueuer';
import type { Classify } from '../pipeline/pipeline.service';
import { JobsService } from './jobs.service';

export interface Fixture {
  home: string;
  handle: DbHandle;
  calls: { jobId: number; kind: RunKind; roundId?: number; intent?: 'refresh' }[];
  /** Job ids the enqueuer was told to cancel (archive). */
  cancelled: number[];
  /** Job ids the enqueuer was told to resume (restore). */
  resumed: number[];
  clock: { t: number };
  /** Calls the hooks the service registered through `onScoreDone`, as a finished score run would. */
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
    cancelJob: (jobId) => void cancelled.push(jobId),
    resumeJob: (jobId) => void resumed.push(jobId),
    onScoreDone: (fn) => void hooks.push(fn),
    state: () => ({}),
    waiting: () => undefined,
  };
  const clock = { t: 1_700_000_000_000 };
  const svc = new JobsService(handle, enq, () => clock.t);
  svc.onModuleInit();
  return {
    home, handle, calls, cancelled, resumed, clock, enq, svc,
    scoreDone: (jobId, score) => hooks.forEach((fn) => fn(jobId, score)),
    cleanup() {
      handle.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

export function seedRun(
  f: Fixture,
  v: { jobId: number; kind: RunKind; state: string; output?: unknown; errorKind?: string; error?: string; profileVersion?: number; startedAt?: number; finishedAt?: number; intent?: 'refresh' },
) {
  // A done row started and finished (at the fixture clock unless given): the company record is ordered and dated by these.
  const at = (t: number | undefined) => (t === undefined ? (v.state === 'done' ? new Date(f.clock.t) : null) : new Date(t));
  f.handle.db
    .insert(runs)
    .values({
      jobId: v.jobId, kind: v.kind, state: v.state, outputJson: v.output === undefined ? null : JSON.stringify(v.output),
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
