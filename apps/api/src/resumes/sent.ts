import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { readCareer } from '../career/state';
import type { DbHandle } from '../db/db';
import { resumeDrafts, resumes, sentResumes } from '../db/schema';
import { resumeFor, type Source } from './current';

/** Which resume went to an employer (backlog 249). Imported by services, imports none. Every write is synchronous, in the caller's
 * transaction. */
type Job = { id: number; company: string };
type Copy = Omit<typeof sentResumes.$inferInsert, 'id' | 'statusEventId' | 'sentAt'>;

/** The resume as it goes out now; null when its file cannot be read. `r`: what `resumeFor` gave for this job. */
function copyOf(h: DbHandle, job: Job, r: ReturnType<typeof resumeFor>, at: Date): Copy | null {
  const row = r.source === 'uploaded' ? undefined
    : h.db.select({ docJson: resumes.approvedJson, draftJson: resumes.draftJson, fileCleanedAt: resumes.fileCleanedAt }).from(resumes).where(r.source === 'job' ? eq(resumes.jobId, job.id) : isNull(resumes.jobId)).get();
  // One whose file was cleaned up is kept by its words (backlog 251).
  const file = r.file ?? (row?.fileCleanedAt ? { name: r.name!, mimeType: 'application/pdf', buffer: Buffer.alloc(0) } : null);
  if (!file) return null;
  return { jobId: job.id, source: r.source, name: file.name, mimeType: file.mimeType, file: file.buffer, fileCleanedAt: row?.fileCleanedAt ?? null, text: r.text, docJson: row?.docJson ?? null, draftJson: row?.draftJson ?? null, attachedAt: at };
}

const attachedTo = (jobId: number) => and(eq(sentResumes.jobId, jobId), isNull(sentResumes.sentAt));

/** The extension put `r` in this job's form: kept until the next one, for when the person says that it was sent. Nothing with the switch off.
 * `still`: it went in before, so what is kept of it stays as it was. */
export function noteAttached(h: DbHandle, job: Job, r: ReturnType<typeof resumeFor>, at: Date, still = false): void {
  if (still && h.db.update(sentResumes).set({ attachedAt: at }).where(and(attachedTo(job.id), eq(sentResumes.source, r.source))).run().changes) return;
  const copy = readCareer(h).enabled ? copyOf(h, job, r, at) : null;
  if (!copy) return;
  h.db.transaction(() => {
    h.db.delete(sentResumes).where(attachedTo(job.id)).run();
    h.db.insert(sentResumes).values(copy).run();
  });
}

/** An application to this job went out: which resume it had is kept for good. It is what the extension attached, unless the job's own was
 * approved after that; else the job's own approved one. With neither nothing is known, and nothing is kept: null.
 * `inForm`: what we attached is known to be what the form had, so nothing else is taken for it.
 * `statusEventId`: the move to Applied that says so; its Undo takes this with it. Null where no move was made (`dropSent` then undoes it). */
export function recordSent(h: DbHandle, job: Job, { statusEventId, at, inForm }: { statusEventId: number | null; at: Date; inForm?: true }): number | null {
  if (!readCareer(h).enabled) return null;
  const attached = h.db.select().from(sentResumes).where(attachedTo(job.id)).get();
  const own = h.db.select({ at: resumes.approvedAt }).from(resumes).where(eq(resumes.jobId, job.id)).get();
  // `home` is for the uploaded file, which a job with its own resume never gets.
  const copy: Copy | null = attached && (inForm || !(own && own.at > attached.attachedAt)) ? attached : own && !inForm ? copyOf(h, job, resumeFor(h, '', job), at) : null;
  if (!copy) return null;
  return h.db.insert(sentResumes).values({ ...copy, id: undefined, statusEventId, sentAt: at } as typeof sentResumes.$inferInsert).returning({ id: sentResumes.id }).get().id;
}

/** Takes back one `recordSent`. */
export function dropSent(h: DbHandle, jobId: number, id: number): void {
  h.db.delete(sentResumes).where(and(eq(sentResumes.id, id), eq(sentResumes.jobId, jobId), isNotNull(sentResumes.sentAt))).run();
}

/** The page is no form of this job's after all: what was noted as attached for it goes. */
export function dropAttached(h: DbHandle, jobId: number): void {
  h.db.delete(sentResumes).where(attachedTo(jobId)).run();
}

const META = { id: sentResumes.id, jobId: sentResumes.jobId, source: sentResumes.source, name: sentResumes.name, sentAt: sentResumes.sentAt };
type Meta = { id: number; jobId: number; source: Source; name: string; sentAt: Date | null };

/** A job's own resume goes for good: its words, its files and every copy of it that went out (backlog 251). Kept copies of the general or the
 * uploaded resume stay. The row left says that there was one: without it a finished copy would be listed under another job (`foldsOf`). */
export function deleteWords(h: DbHandle, jobId: number, at: Date): void {
  h.db.delete(resumes).where(eq(resumes.jobId, jobId)).run();
  h.db.delete(sentResumes).where(and(eq(sentResumes.jobId, jobId), eq(sentResumes.source, 'job'))).run();
  h.db.delete(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).run();
  h.db.insert(resumeDrafts).values({ jobId, state: 'deleted', updatedAt: at }).run();
}

/** The newest sent copy, with its words and without its file. */
export function lastSent(h: DbHandle, jobId: number) {
  return h.db.select({ ...META, text: sentResumes.text, docJson: sentResumes.docJson, draftJson: sentResumes.draftJson, fileCleanedAt: sentResumes.fileCleanedAt }).from(sentResumes)
    .where(and(eq(sentResumes.jobId, jobId), isNotNull(sentResumes.sentAt))).orderBy(desc(sentResumes.id)).limit(1).get();
}

/** The job's own resume went out: it is not made, edited, approved or deleted any more. */
export const isLocked = (h: DbHandle, jobId: number): boolean => lockedJobs(h, jobId).size > 0;
/** The locked jobs with when each was last sent; `jobId`: of that one alone. */
export function lockedJobs(h: DbHandle, jobId?: number): Map<number, Date> {
  const rows: Meta[] = h.db.select(META).from(sentResumes)
    .where(and(eq(sentResumes.source, 'job'), isNotNull(sentResumes.sentAt), jobId === undefined ? undefined : eq(sentResumes.jobId, jobId))).orderBy(sentResumes.id).all();
  return new Map(rows.map((r) => [r.jobId, r.sentAt!]));
}

/** The moves to Applied whose resume is known. */
export const sentEvents = (h: DbHandle, jobId: number): (number | null)[] =>
  h.db.select({ id: sentResumes.statusEventId }).from(sentResumes).where(and(eq(sentResumes.jobId, jobId), isNotNull(sentResumes.statusEventId))).all().map((r) => r.id);

/** The bytes that went out. */
export const sentFile = (h: DbHandle, jobId: number, id: number) =>
  h.db.select({ name: sentResumes.name, mimeType: sentResumes.mimeType, file: sentResumes.file, text: sentResumes.text, docJson: sentResumes.docJson, draftJson: sentResumes.draftJson, fileCleanedAt: sentResumes.fileCleanedAt }).from(sentResumes)
    .where(and(eq(sentResumes.id, id), eq(sentResumes.jobId, jobId), isNotNull(sentResumes.sentAt))).get();

