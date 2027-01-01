import { CLEAN_DAYS, type ResumeCleanup, type PurgeJob } from '@jh/shared';
import { ConflictException, Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { putCareer, readCareer } from '../career/state';
import type { DbHandle } from '../db/db';
import { jobs, resumeDrafts, resumes, sentResumes, statusEvents } from '../db/schema';
import { DB } from '../db/tokens';
import { foldsOf } from '../jobs/duplicates';
import { CLOCK, originalLabel } from '../jobs/jobs.service';
import { storedObject } from '../stored-json';
import { mustBeOn } from './draft-run';
import { JobResumeService } from './job-resume.service';
import { rebuilt } from './kept';
import { deleteWords, lockedJobs } from './sent';

const DAY_MS = 86_400_000;
const NO_FILE = Buffer.alloc(0);

/** Since when a job is Done; null for any other, and for one whose newest move does not say so. A job that came back and was finished
 * again counts from then. */
export function doneSince(h: DbHandle, jobId: number): Date | null {
  const job = h.db.select({ status: jobs.status, at: jobs.statusChangedAt }).from(jobs).where(eq(jobs.id, jobId)).get();
  if (job?.status !== 'done') return null;
  const last = h.db.select({ to: statusEvents.toStatus, at: statusEvents.at }).from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(1).get();
  return last?.to === 'done' ? (last.at > job.at ? last.at : job.at) : null;
}

/** The jobs that have a resume made for them, in any state; the general resume and its copies are none. A resume being made has no words
 * yet. Copies listed under another job are left out. */
function jobsWithResume(h: DbHandle): number[] {
  const folds = foldsOf(h);
  const ids = new Set([
    ...h.db.select({ id: resumes.jobId }).from(resumes).where(isNotNull(resumes.jobId)).all(),
    ...h.db.select({ id: resumeDrafts.jobId }).from(resumeDrafts).where(and(isNotNull(resumeDrafts.jobId), isNotNull(resumeDrafts.draftJson))).all(),
    ...h.db.select({ id: sentResumes.jobId }).from(sentResumes).where(eq(sentResumes.source, 'job')).all(),
  ].map((r) => r.id!));
  return [...ids].filter((id) => !folds.has(id)).sort((a, b) => a - b);
}

/** Deletes the files of old resumes, and on request whole resumes (backlog 251). What to delete is always said by a rule that holds: Done,
 * since a known day, made for that job. Everything else stays. */
@Injectable()
export class ResumeCleaner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('resume-cleanup');
  private timer: NodeJS.Timeout | undefined;

  constructor(@Inject(DB) private readonly handle: DbHandle, private readonly jobResumes: JobResumeService, @Inject(CLOCK) private readonly now: () => number) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => this.cleanFiles(), DAY_MS);
    this.timer.unref();
    this.cleanFiles();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** The daily run: the files go, the words stay. Never throws; one job that fails leaves the others theirs. */
  cleanFiles(): number[] {
    const cleaned: number[] = [];
    let failed = 0;
    try {
      const { enabled, cleanDays } = readCareer(this.handle);
      if (!enabled) return [];
      const until = this.now() - cleanDays * DAY_MS;
      for (const id of jobsWithResume(this.handle)) {
        try {
          if (this.handle.db.transaction(() => this.cleanJob(id, until), { behavior: 'immediate' })) cleaned.push(id);
        } catch (e) {
          failed++;
          this.log.error({ event: 'resume-files-not-cleaned', jobId: id, error: e instanceof Error ? e.name : typeof e });
        }
      }
    } catch (e) {
      this.log.error({ event: 'resume-cleanup-failed', error: e instanceof Error ? e.name : typeof e });
    }
    if (cleaned.length || failed) this.log.log({ event: 'resume-files-cleaned', jobs: cleaned.length, failed });
    return cleaned;
  }

  /** A file goes only when its words make the same text again. */
  private cleanJob(jobId: number, until: number): boolean {
    const { db } = this.handle;
    const since = doneSince(this.handle, jobId);
    if (!since || since.getTime() > until) return false;
    const at = new Date(this.now());
    let any = false;
    const own = db.select({ id: resumes.id, docJson: resumes.approvedJson, draftJson: resumes.draftJson, text: resumes.approvedText }).from(resumes)
      .where(and(eq(resumes.jobId, jobId), isNull(resumes.fileCleanedAt))).get();
    if (own && rebuilt(own.docJson, own.draftJson, own.text)) {
      db.update(resumes).set({ approvedPdf: NO_FILE, fileCleanedAt: at }).where(eq(resumes.id, own.id)).run();
      any = true;
    }
    for (const s of db.select({ id: sentResumes.id, docJson: sentResumes.docJson, draftJson: sentResumes.draftJson, text: sentResumes.text }).from(sentResumes)
      .where(and(eq(sentResumes.jobId, jobId), eq(sentResumes.source, 'job'), isNull(sentResumes.fileCleanedAt))).all()) {
      if (!rebuilt(s.docJson, s.draftJson, s.text)) continue;
      db.update(sentResumes).set({ file: NO_FILE, fileCleanedAt: at }).where(eq(sentResumes.id, s.id)).run();
      any = true;
    }
    // The file of the version before, kept for Undo; its words are in `undoJson`.
    const undo = db.select({ id: resumeDrafts.id, json: resumeDrafts.undoJson }).from(resumeDrafts).where(and(eq(resumeDrafts.jobId, jobId), isNotNull(resumeDrafts.undoPdf))).get();
    const was = storedObject<{ row: { approvedJson: string; draftJson: string; approvedText: string } | null }>(undo?.json)?.row;
    if (undo && was && rebuilt(was.approvedJson, was.draftJson, was.approvedText)) {
      db.update(resumeDrafts).set({ undoPdf: null }).where(eq(resumeDrafts.id, undo.id)).run();
      any = true;
    }
    return any;
  }

  /** What Purge now would delete: every resume made for a job that is Done. `key` is what the person was shown. */
  private purgeable(): { key: string; jobs: PurgeJob[] } {
    const locked = lockedJobs(this.handle);
    const list = jobsWithResume(this.handle).filter((id) => doneSince(this.handle, id))
      .map((id): PurgeJob => ({ jobId: id, ...(originalLabel(this.handle.db, id) ?? { company: '', title: '' }), sent: locked.has(id) }));
    return { jobs: list, key: createHash('sha256').update(JSON.stringify(list)).digest('hex') };
  }

  view(): ResumeCleanup {
    mustBeOn(this.handle);
    return { days: readCareer(this.handle).cleanDays, purge: this.purgeable() };
  }

  setDays(days: number): ResumeCleanup {
    mustBeOn(this.handle);
    putCareer(this.handle, { cleanDays: CLEAN_DAYS.parse(days) });
    return this.view();
  }

  /** Deletes what was shown, all of it or nothing. */
  purge(key: string): ResumeCleanup {
    mustBeOn(this.handle);
    const gone = this.handle.db.transaction(() => {
      const list = this.purgeable();
      if (list.key !== key) throw new ConflictException('The list changed. Look again.');
      for (const { jobId } of list.jobs) deleteWords(this.handle, jobId, new Date(this.now()));
      return list.jobs;
    }, { behavior: 'immediate' });
    for (const { jobId } of gone) this.jobResumes.forget(jobId);
    this.log.log({ event: 'resumes-purged', jobs: gone.length, sent: gone.filter((j) => j.sent).length });
    return this.view();
  }
}
