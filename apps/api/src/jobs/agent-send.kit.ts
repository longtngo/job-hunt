import { desc, eq } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { ratingEvents, statusEvents } from '../db/schema';
import type { JobsService } from './jobs.service';

/** The rows an Apply for me send left (the feature is removed, its rows stay): a move to Applied marked `agent`, and its applied signal by the agent. */
export function agentSend(f: { svc: JobsService; handle: DbHandle }, jobId: number): void {
  const { db } = f.handle;
  f.svc.setStatus(jobId, 'applied', 'user');
  const e = db.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(1).get()!;
  db.update(statusEvents).set({ undoJson: JSON.stringify({ ...JSON.parse(e.undoJson!), agent: true }) }).where(eq(statusEvents.id, e.id)).run();
  const had = db.select().from(ratingEvents).where(eq(ratingEvents.jobId, jobId)).all().filter((r) => r.kind === 'applied');
  if (had.some((r) => r.statusEventId === e.id)) db.update(ratingEvents).set({ by: 'agent' }).where(eq(ratingEvents.statusEventId, e.id)).run();
  else if (!had.length) db.insert(ratingEvents).values({ jobId, kind: 'applied', by: 'agent', statusEventId: e.id, at: e.at }).run();
}
