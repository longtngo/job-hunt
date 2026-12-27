import { ClosedReason, JobCheck, LastCheck } from '@jh/shared';
import { isNotNull, isNull, sql, and, eq } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { jobs, statusEvents } from '../db/schema';

type Job = Pick<typeof jobs.$inferSelect, 'status' | 'outcome' | 'archivedAt'>;
type Event = typeof statusEvents.$inferSelect;

/** What Filtered asks of every entry: the job is Done, not archived, its newest event is a move to Done whose outcome is still the job's,
 * and no OK or Keep out confirmed that event. */
export const isListed = (j: Job, e: Event | null | undefined, okd: Set<number | null>): e is Event =>
  j.status === 'done' && j.archivedAt === null && e?.toStatus === 'done' && j.outcome === e.outcome && !okd.has(e.id);

/** A closing nobody has answered: listed, made by the still-open check, and no ending said. */
export const unansweredClosing = (j: Job, e: Event | null | undefined, okd: Set<number | null>): e is Event =>
  isListed(j, e, okd) && e.closedJson !== null && e.ending === null;

/** The jobs whose newest event is a closing that still stands as the app left it: no ending said and no other outcome (a job the person
 * then finished as theirs was a real application). One statement. */
export const closedJobIds = (db: DbHandle['db']): Set<number> =>
  new Set(db.select({ id: statusEvents.jobId }).from(statusEvents).innerJoin(jobs, eq(jobs.id, statusEvents.jobId))
    .where(and(isNotNull(statusEvents.closedJson), isNull(statusEvents.ending), sql`${jobs.outcome} is ${statusEvents.outcome}`,
      sql`${statusEvents.id} = (select max(s.id) from status_events s where s.job_id = ${statusEvents.jobId})`)).all().map((r) => r.id));

const parseJson = (raw: string | null): unknown => { try { return JSON.parse(raw ?? 'null'); } catch { return null; } };

/** A stored closed_json; null when it is not one. */
export const parseReason = (raw: string | null): ClosedReason | null => ClosedReason.safeParse(parseJson(raw)).data ?? null;

/** A stored check_json; null when it is not one. */
export const parseCheck = (raw: string | null): JobCheck | null => JobCheck.safeParse(parseJson(raw)).data ?? null;

/** A stored last_check_json; null when it is not one. */
export const parseLast = (raw: string | null): LastCheck | null => LastCheck.safeParse(parseJson(raw)).data ?? null;
