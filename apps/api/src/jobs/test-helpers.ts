import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, desc, eq } from 'drizzle-orm';
import { ErrorKind, type RunKind, type ScoreOutput, type YourScoresPatch } from '@jh/shared';
import { openDb, type DbHandle } from '../db/db';
import { jobs, learnedPrefs, runs, statusEvents } from '../db/schema';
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
    onCarried: () => undefined,
    onReadClosed: () => undefined,
    state: () => ({}),
    progress: () => undefined,
    waiting: () => undefined,
  };
  const clock = { t: 1_700_000_000_000 };
  const svc = new JobsService(handle, enq, () => clock.t);
  svc.onModuleInit();
  // A move into Snoozed gets a wake time an hour out unless the test says otherwise; 'in', not `=== undefined`, so a test can pass `{ snoozeUntil: undefined }` to send none; `snoozeForever` sends none too.
  const setStatus = svc.setStatus.bind(svc);
  svc.setStatus = (id, to, by, o = {}) => setStatus(id, to, by, to === 'snoozed' && !('snoozeUntil' in o) && !o.snoozeForever ? { ...o, snoozeUntil: new Date(clock.t + 3_600_000).toISOString() } : o);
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

/** A learned dealbreaker row; `lineageId` defaults to its own id (a fresh rule starts its own lineage). Returns its id. */
export function seedRule(
  f: Fixture,
  o: { text: string; jobs?: number[]; block?: 'conflict' | 'newer' | null; blockWhy?: string | null; userOn?: boolean | null; lineageId?: number; state?: 'active' | 'deleted' | 'replaced'; rev?: number },
): number {
  const now = new Date(f.clock.t);
  const row = f.handle.db.insert(learnedPrefs).values({
    text: o.text, origin: 'learned', kind: 'dealbreaker', state: o.state ?? 'active', rev: o.rev ?? 0, jobsJson: o.jobs ?? null,
    block: o.block ?? null, blockWhy: o.blockWhy ?? null, userOn: o.userOn ?? null, lineageId: o.lineageId ?? null, createdAt: now, updatedAt: now,
  }).returning({ id: learnedPrefs.id }).get();
  if (o.lineageId === undefined) f.handle.db.update(learnedPrefs).set({ lineageId: row.id }).where(eq(learnedPrefs.id, row.id)).run();
  return row.id;
}

/** Seeds a done score run of `jobId` that hit `learned` rules (and `chips`), scores it 2 so auto-dismiss lists it, and returns the dismissal's
 * status event id. The test sets `autoDismissOn` and `autoDismissBelow` first. */
export function rejectedBy(f: Fixture, jobId: number, learned: { id: number; text: string }[], chips: string[] = []): number {
  seedRun(f, { jobId, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: [...chips, ...learned.map((l) => l.text)], learnedHits: learned } });
  f.scoreDone(jobId, 2);
  const ev = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).get();
  if (ev?.dismissScore !== 2) throw new Error(`job ${jobId} was not auto-dismissed at score 2`);
  return ev.id;
}

/** A patch writing an `overall` rating, which the real patch refuses: the service does not validate, so this leaves the history row an
 * earlier version wrote, which learning still reads. */
export const historyOverall = (overall: number | null) => ({ overall }) as object as YourScoresPatch;
