import { and, eq } from 'drizzle-orm';
import type { ParseOutput } from '@jh/shared';
import { duplicateAnswers, jobs, runs, statusEvents } from '../db/schema';
import { seedRun, type Fixture } from './test-helpers';

export type JobSet = Partial<typeof jobs.$inferInsert> & { company?: string; title?: string; read?: false };
export type Kit = ReturnType<typeof foldKit>;

/** Builders of jobs, moves and answers on one fixture's rows. */
export function foldKit(f: Fixture) {
  const db = () => f.handle.db;
  const at = (n: number) => new Date(f.clock.t + n * 1000);
  let n = 0;
  /** A job in To decide with a read post, unless `read: false`. */
  function job({ company = 'Acme', title = 'Staff Engineer', read, ...set }: JobSet = {}): number {
    const url = `https://boards.example.com/jobs/${++n}`;
    const { id } = db().insert(jobs).values({ url, urlKey: url, status: 'ingested', statusChangedAt: at(0), createdAt: at(0), ...set }).returning({ id: jobs.id }).get();
    const post: ParseOutput = { companyName: company, positionTitle: title, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [] };
    if (read !== false) seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post });
    return id;
  }
  const event = (jobId: number, set: Partial<typeof statusEvents.$inferInsert> = {}) => db().insert(statusEvents)
    .values({ jobId, fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', at: at(jobId), ...set }).returning({ id: statusEvents.id }).get().id;
  const patch = (id: number, set: Partial<typeof jobs.$inferInsert>) => db().update(jobs).set(set).where(eq(jobs.id, id)).run();
  const matchRun = (jobId: number, output: unknown) => db().insert(runs).values({ jobId, kind: 'match', state: 'done', outputJson: typeof output === 'string' ? output : JSON.stringify(output), createdAt: at(0) }).returning({ id: runs.id }).get().id;
  const answer = (jobId: number, same: boolean | null, otherId: number) => {
    const runId = db().select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).all().at(-1)!.dupRun!;
    db().insert(duplicateAnswers).values({ jobId, runId, same, at: at(9), otherId }).run();
  };
  /** A copy of `of` the app moved to Done; `copyOf`: what its run named. */
  function moved(of: number, o: { copyOf?: number | null; output?: unknown; job?: JobSet } = {}): number {
    const id = job({ status: 'done', outcome: 'Abandoned', duplicateOf: of, ...o.job });
    const copyOf = o.copyOf === undefined ? of : o.copyOf;
    event(id, { dupRun: matchRun(id, o.output ?? { copyOf, checked: [of], failed: false, confidence: 90 }) });
    return id;
  }
  /** A copy the user finished before it reached To decide. */
  function passed(of: number, note: string | null, ev: Partial<typeof statusEvents.$inferInsert> = {}, set: JobSet = {}): number {
    const id = job({ status: 'done', outcome: 'Abandoned', duplicateOf: of, ...set });
    event(id, { note, undoJson: '{}', ...ev });
    return id;
  }
  const renamed = (id: number, copyOf: number) => db().update(runs).set({ outputJson: JSON.stringify({ copyOf, checked: [copyOf], failed: false, confidence: 90 }) })
    .where(and(eq(runs.jobId, id), eq(runs.kind, 'match'))).run();
  return { db, at, job, event, patch, matchRun, answer, moved, passed, renamed };
}
