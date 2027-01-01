// What the person submitted after Fill the form, and the job's move to Applied (backlog 287). The page says nothing here that is believed: which job
// a page is comes from the stored links, and a question about a job is answered by the person. Logs carry counts and ids, never a label or a value.
import { ConflictException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { statusLabel, type FillMaybe, type FillSend, type FillSent, type FillUnsent, type SentAnswer } from '@jh/shared';
import { neverSaved } from '@jh/shared/private-answers';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { jobs, sentForms, statusEvents } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK, JobsService, originalLabel, UNDO_WINDOW } from '../jobs/jobs.service';
import { LinksService } from '../jobs/links.service';
import { pickOf } from '../jobs/picks';
import { answered, formOf, type FormJson, type SentRow } from '../jobs/sent-forms';
import { resumeFor } from '../resumes/current';
import { dropSent, noteAttached, recordSent } from '../resumes/sent';
import { aboutPage, FILL_HOME } from './fill.service';
import { jobForPage } from './job-for-page';

const MAX_ANSWERS = 300;
const cut = (s: string, n: number) => s.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');
/** The extension has left these out already; what it did not know for one is left out here, by its words. */
const kept = (a: SentAnswer) => neverSaved({ label: a.label, name: null, attrs: '', section: '' }) === null;

@Injectable()
export class SentFormsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('sent-form');
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(CLOCK) private readonly now: () => number,
    private readonly jobs: JobsService,
    private readonly links: LinksService,
    @Inject(FILL_HOME) private readonly home: string,
  ) {}

  onApplicationBootstrap() { this.sweep(); }
  onModuleDestroy() { clearTimeout(this.timer); }

  private get db() { return this.handle.db; }

  /** One send, told once or many times: the same key is one record and at most one move. */
  save(b: FillSend): FillSent {
    this.sweep();
    return this.db.transaction((): FillSent => {
      const prior = this.db.select().from(sentForms).where(eq(sentForms.key, b.key)).get();
      // Nor does a question told again undo the no that was given on the job page.
      if (prior?.state === 'sent' || (prior?.state === 'dropped' && !b.confirmed)) return this.reply(prior);
      const found = jobForPage(this.handle, b);
      const jobId = found && ('job' in found ? found.job : b.jobId === found.maybe ? found.maybe : null);
      if (jobId === null) return this.ask(b, found && 'maybe' in found ? found.maybe : null);
      const answers = b.answers.filter(kept).slice(0, MAX_ANSWERS).map((a) => ({ ...a, label: cut(a.label, 1000), value: cut(a.value, 20_000) }));
      const form: FormJson = { answers, selfId: b.selfId + b.answers.filter((a) => neverSaved({ label: a.label, name: null, attrs: '', section: '' }) === 'self-id').length, ...(b.file && { file: { ...b.file, name: cut(b.file.name, 300) } }) };
      const cols = { jobId, state: 'open' as const, saidBy: null, droppedAt: null, at: new Date(b.at), pageUrl: b.pageUrl, formJson: JSON.stringify(form) };
      const row = prior ? this.db.update(sentForms).set(cols).where(eq(sentForms.id, prior.id)).returning().get()!
        : this.db.insert(sentForms).values({ key: b.key, ...cols }).returning().get();
      const done = this.reply(b.confirmed ? this.confirm(row, b.confirmed) : row);
      this.log.log({ event: 'sent-form', id: row.id, job: jobId, answers: answers.length, confirmed: b.confirmed, state: 'state' in done ? done.state : null });
      return done;
    });
  }

  /** The record, the move it made and the resume it kept are taken back. `added`: the job was added for it, so it goes too. */
  async undo(key: string, added?: number): Promise<FillUnsent> {
    this.sweep();
    const job = this.db.transaction(() => {
      const row = this.db.select().from(sentForms).where(eq(sentForms.key, key)).get();
      if (!row) return null; // taken back already: the reply was lost
      this.unmove(row);
      this.db.delete(sentForms).where(eq(sentForms.id, row.id)).run();
      return row.jobId;
    });
    const removed = added !== undefined && (job === null || job === added) && (await this.jobs.removeAdded(added));
    return removed ? { removed: true } : job === null ? {} : { stage: this.stage(job) };
  }

  /** The person's answer on the job page to "Did it go through?". A no hides the record; it is deleted when its Undo is over. */
  answer(jobId: number, id: number, sent: boolean): void {
    this.sweep();
    this.db.transaction(() => {
      const row = this.rowOf(jobId, id);
      if (row.state !== 'open') throw new ConflictException('This was answered already.');
      if (sent) this.confirm(row, 'user');
      else this.db.update(sentForms).set({ state: 'dropped', droppedAt: new Date(this.now()) }).where(eq(sentForms.id, id)).run();
    });
    if (!sent) this.later();
  }

  /** Takes that answer back: the question is open again. */
  reopen(jobId: number, id: number): void {
    this.sweep();
    this.db.transaction(() => {
      const row = this.rowOf(jobId, id);
      if (row.state === 'open') return;
      if (row.state === 'sent' && row.saidBy !== 'user') throw new ConflictException('The site said that this was sent.');
      this.db.update(sentForms).set({ state: 'open', saidBy: null, droppedAt: null, statusEventId: null, sentResumeId: null }).where(eq(sentForms.id, id)).run();
      if (row.state === 'sent') this.unmove(row);
    });
  }

  private rowOf(jobId: number, id: number): SentRow {
    const row = this.db.select().from(sentForms).where(and(eq(sentForms.id, id), eq(sentForms.jobId, jobId))).get();
    if (!row) throw new NotFoundException('These answers are no longer saved.');
    return row;
  }

  /** It was sent: the job goes to Applied from any stage before it, as the agent's own send does; from a later one it stays. */
  private confirm(row: SentRow, by: 'site' | 'user'): SentRow {
    const j = this.jobs.job(row.jobId);
    const form = formOf(row);
    const newest = this.db.select().from(statusEvents).where(eq(statusEvents.jobId, j.id)).orderBy(desc(statusEvents.id)).limit(1).get();
    // Finished since it was sent (told late): it stays so.
    const over = j.status === 'done' && !!newest && newest.at.getTime() > row.at.getTime();
    const moves = (['initialized', 'ingested', 'done'].includes(j.status) && !over) || (j.status === 'snoozed' && newest?.fromStatus === 'ingested');
    const label = { id: j.id, company: originalLabel(this.db, j.id)?.company ?? '' };
    const file = form.file;
    // The file in the form is one of ours for another page or none: only the general one can be told from here.
    if (file?.ours && file.of !== j.id && file.source === 'general') noteAttached(this.handle, label, resumeFor(this.handle, this.home, null), new Date(this.now()));
    const ours = !!file?.ours && (file.of === j.id || file.source === 'general');
    const at = new Date(this.now());
    let statusEventId: number | null = null, sentResumeId: number | null = null;
    if (moves) {
      if (j.archivedAt) {
        form.archivedAt = j.archivedAt.getTime();
        this.jobs.patch(j.id, { archived: false });
      }
      statusEventId = this.jobs.setStatus(j.id, 'applied', 'user', { form: ours ? 'ours' : 'other' }).eventId;
    } else if (ours) sentResumeId = recordSent(this.handle, label, { statusEventId: null, at, inForm: true });
    return this.db.update(sentForms).set({ state: 'sent', saidBy: by, statusEventId, sentResumeId, formJson: JSON.stringify(form) }).where(eq(sentForms.id, row.id)).returning().get()!;
  }

  private unmove(row: SentRow): void {
    if (row.sentResumeId !== null) dropSent(this.handle, row.jobId, row.sentResumeId);
    if (row.statusEventId === null) return;
    const newest = this.db.select({ id: statusEvents.id }).from(statusEvents).where(eq(statusEvents.jobId, row.jobId)).orderBy(desc(statusEvents.id)).limit(1).get();
    if (newest?.id !== row.statusEventId) throw new ConflictException('This job has moved since, so it stays.');
    this.jobs.undoMove(row.jobId, row.statusEventId);
    const { archivedAt } = formOf(row);
    if (archivedAt === undefined) return;
    this.jobs.patch(row.jobId, { archived: true });
    this.db.update(jobs).set({ archivedAt: new Date(archivedAt) }).where(eq(jobs.id, row.jobId)).run();
  }

  /** No job is sure to be the page's: the one it may be, for the person to say. */
  private ask(b: FillSend, maybe: number | null): FillSent {
    const named = (id: number, more: Partial<FillMaybe> = {}) => {
      const l = originalLabel(this.db, id);
      return l?.title && l.company ? { maybe: { id, title: l.title, company: l.company, ...more } } : { none: true as const };
    };
    if (maybe !== null) return named(maybe);
    const likely = b.title ? this.links.likely(aboutPage(b)) : null;
    return likely ? named(likely.id, { link: `${pickOf(likely).standing}, from ${pickOf(likely).site}` }) : { none: true };
  }

  private stage(jobId: number): string {
    const j = this.jobs.job(jobId);
    return j.archivedAt ? 'Archived' : j.status === 'initialized' || j.status === 'ingested' ? 'To decide' : statusLabel(j.status);
  }

  private reply(row: SentRow): FillSent {
    const l = originalLabel(this.db, row.jobId);
    return {
      id: row.id, job: { id: row.jobId, title: l?.title ?? '', company: l?.company ?? '' },
      state: row.state === 'open' ? 'open' : row.statusEventId === null ? 'kept' : 'applied', stage: this.stage(row.jobId), answers: answered(formOf(row)),
    };
  }

  /** Deletes what the person said was not sent, once that can no longer be undone. */
  private sweep(): void {
    this.db.delete(sentForms).where(and(eq(sentForms.state, 'dropped'), lt(sentForms.droppedAt, new Date(this.now() - UNDO_WINDOW)))).run();
    if (this.db.select({ id: sentForms.id }).from(sentForms).where(eq(sentForms.state, 'dropped')).get()) this.later();
  }
  private later(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.handle.sqlite.open && this.sweep(), UNDO_WINDOW + 1_000);
    this.timer.unref();
  }
}
