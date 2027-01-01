import { and, inArray } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { applyRuns, jobs, statusEvents } from '../db/schema';
import { openForms } from './sent-forms';

/** Statuses that mean the user applied. */
export const APPLIED_STATUSES: readonly string[] = ['applied', 'screening', 'interviewing', 'offered', 'negotiation'];
/** Apply runs that sent or may have sent (a form of yours that the site did not confirm counts as `confirm`, `openForms`); `confirm` alone is pending ("Did it go through?"). `maybeSent` alone never counts. */
export const APPLIED_RUN_STATES = ['submitted', 'submitting', 'confirm'] as const;
export type Applied = { at: Date; pending: boolean };
export type ApplySignal = { state: string; startedAt: Date | null; endedAt: Date | null; createdAt: Date };

/** The earliest date any applied signal holds, else null; `pending` when the only signals are runs at confirm. */
export function appliedAt(
  j: { status: string; outcome: string | null; statusChangedAt: Date },
  events: { toStatus: string; at: Date }[],
  runs: ApplySignal[],
): Applied | null {
  const sure = [
    ...events.filter((e) => APPLIED_STATUSES.includes(e.toStatus)).map((e) => e.at),
    ...(j.status === 'done' && j.outcome !== null && j.outcome !== 'Abandoned' ? [j.statusChangedAt] : []),
    ...runs.filter((r) => r.state === 'submitted' || r.state === 'submitting').map((r) => r.endedAt ?? r.startedAt ?? r.createdAt),
  ];
  const pending = runs.filter((r) => r.state === 'confirm').map((r) => r.startedAt ?? r.createdAt);
  const all = [...sure, ...pending];
  if (!all.length) return null;
  return { at: new Date(Math.min(...all.map((d) => d.getTime()))), pending: sure.length === 0 };
}

/** appliedAt for `ids` (three reads); a job with no signal is absent. */
export function appliedOf(db: DbHandle['db'], ids: number[]): Map<number, Applied> {
  const m = new Map<number, Applied>();
  if (!ids.length) return m;
  const evs = db.select().from(statusEvents).where(inArray(statusEvents.jobId, ids)).all();
  const rs = db.select().from(applyRuns).where(and(inArray(applyRuns.jobId, ids), inArray(applyRuns.state, [...APPLIED_RUN_STATES]))).all();
  const forms = openForms(db, ids);
  for (const j of db.select().from(jobs).where(inArray(jobs.id, ids)).all()) {
    const a = appliedAt(j, evs.filter((e) => e.jobId === j.id), [...rs, ...forms].filter((r) => r.jobId === j.id));
    if (a) m.set(j.id, a);
  }
  return m;
}
