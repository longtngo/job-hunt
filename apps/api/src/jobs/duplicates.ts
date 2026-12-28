import { companyKey, MatchOutput, ParseOutput, type MatchExample } from '@jh/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { duplicateAnswers, jobs, runs, statusEvents } from '../db/schema';

const parseJson = (raw: string | null) => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };

/** The newest answer row per (job, run) from rows given newest first: the one that counts. */
export function newestAnswers<T extends { jobId: number; runId: number }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((a) => { const k = `${a.jobId}:${a.runId}`; return !seen.has(k) && !!seen.add(k); });
}

/** Past counted answers of the user (the newest row per run; OK-all rows, `same` null, are not counted) as prompt examples for the copy
 * judge: same company first, then newest, at most `limit`, and at least 2 "different" ones whenever any exist (all-"same" examples
 * pushed same-team pairs over the line). */
export function matchExamples(db: DbHandle['db'], company: string, limit = 6): MatchExample[] {
  const rows = newestAnswers(db.select({ runId: duplicateAnswers.runId, jobId: duplicateAnswers.jobId, same: duplicateAnswers.same, output: runs.outputJson })
    .from(duplicateAnswers).innerJoin(runs, eq(runs.id, duplicateAnswers.runId))
    .orderBy(desc(duplicateAnswers.at), desc(duplicateAnswers.id)).all())
    .filter((r) => r.same !== null); // the newest row decides; an OK-all newest hides older answers
  // a known post's answer was never about the judge (backlog 85)
  const pairs = rows.flatMap((r) => {
    const o = MatchOutput.safeParse(parseJson(r.output));
    return o.success && o.data.copyOf !== null && !o.data.knownPost ? [{ same: r.same === true, a: r.jobId, b: o.data.copyOf }] : [];
  });
  const titles = new Map<number, ParseOutput>();
  const reads = pairs.length ? db.select().from(runs).where(and(eq(runs.kind, 'read'), eq(runs.state, 'done'), inArray(runs.jobId, pairs.flatMap((p) => [p.a, p.b])))).orderBy(runs.id).all() : [];
  for (const r of reads) { const p = ParseOutput.safeParse(parseJson(r.outputJson)); if (p.success) titles.set(r.jobId, p.data); }
  const mine = companyKey(company);
  const all = pairs.flatMap((p) => {
    const [a, b] = [titles.get(p.a), titles.get(p.b)];
    return a && b ? [{ own: companyKey(a.companyName) === mine, ex: { company: a.companyName, titleA: a.positionTitle, titleB: b.positionTitle, same: p.same } }] : [];
  });
  all.sort((x, y) => Number(y.own) - Number(x.own)); // stable: newest first within each group
  const pick = all.slice(0, limit);
  const rest = all.slice(limit).filter((x) => !x.ex.same);
  for (let i = pick.length; i-- > 0 && rest.length && pick.filter((x) => !x.ex.same).length < 2;) if (pick[i].ex.same) pick[i] = rest.shift()!;
  return pick.map((x) => x.ex);
}

export type Move = { eventId: number; runId: number; archived: boolean };

/** The move of a job from rows already read: it is Done, its newest status event is a move to Done (it has `dup_run`), and its outcome is
 * still that event's (an outcome the user set since writes no event: they decided it, as for a low-score dismissal). Null for every other job. */
export function moveOf(j: Pick<typeof jobs.$inferSelect, 'status' | 'outcome' | 'archivedAt'>, e: Pick<typeof statusEvents.$inferSelect, 'id' | 'toStatus' | 'outcome' | 'dupRun'> | null | undefined): Move | null {
  return j.status === 'done' && e?.toStatus === 'done' && e.dupRun !== null && j.outcome === e.outcome ? { eventId: e.id, runId: e.dupRun, archived: j.archivedAt !== null } : null;
}

/** A moved copy (`moveOf`), answered or not, read for one job. Null for every other job. */
export function movedCopy(db: DbHandle['db'], jobId: number): Move | null {
  const j = db.select({ status: jobs.status, outcome: jobs.outcome, archivedAt: jobs.archivedAt }).from(jobs).where(eq(jobs.id, jobId)).get();
  const e = db.select({ id: statusEvents.id, toStatus: statusEvents.toStatus, outcome: statusEvents.outcome, dupRun: statusEvents.dupRun }).from(statusEvents)
    .where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(1).get();
  return j ? moveOf(j, e) : null;
}

/** A moved copy still waiting for its answer: unarchived, and no answer row exists for `(job, dup_run)`. Null for every other job. */
export function listedDup(db: DbHandle['db'], jobId: number): { eventId: number; runId: number } | null {
  const m = movedCopy(db, jobId);
  if (!m || m.archived) return null;
  const answered = db.select({ id: duplicateAnswers.id }).from(duplicateAnswers).where(and(eq(duplicateAnswers.jobId, jobId), eq(duplicateAnswers.runId, m.runId))).get();
  return answered ? null : { eventId: m.eventId, runId: m.runId };
}

/** The `${jobId}:${runId}` of every answer row for `runIds`, in one read (the list's per-copy "answered" check). */
export function answeredPairs(db: DbHandle['db'], runIds: number[]): Set<string> {
  if (!runIds.length) return new Set();
  return new Set(db.select({ jobId: duplicateAnswers.jobId, runId: duplicateAnswers.runId }).from(duplicateAnswers).where(inArray(duplicateAnswers.runId, runIds)).all().map((a) => `${a.jobId}:${a.runId}`));
}

/** Appends the user's answer to a moved copy (same null = OK all, never counted). Append-only: the newest row per (job, run) is the answer. */
export function writeDupAnswer(db: DbHandle['db'], jobId: number, runId: number, same: boolean | null, at: Date): void {
  db.insert(duplicateAnswers).values({ jobId, runId, same, at }).run();
}
