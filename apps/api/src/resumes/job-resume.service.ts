import { JobResumeCall, postText, prompts, ResumeAskCall, ResumeFactsCall, type FolderFact, type FolderFactAnswer, type FolderFacts, ResumeDoc, WORDING_REFUSED, WordingDraft, type Career, type WordingChange, type JobResumeAsked, type JobResumePut, type JobResumeRow, type JobResumeState, type JobResumeView, type Outdated, type ReviewView } from '@jh/shared';
import { ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { FOLDERS_FOR, type FoldersFor } from '../ai-tools/ai-tools.service';
import { withFolders, type Models } from '../ai/models';
import { TIMEOUT_MS } from '../ai/tasks';
import { readCareer, saveCareer, type CareerRow } from '../career/state';
import { sourceText } from '../career/text';
import { FolderUse } from '../context-folders/context-folders';
import type { DbHandle } from '../db/db';
import { jobs, resumeDrafts, resumes } from '../db/schema';
import { DB } from '../db/tokens';
import { foldsOf } from '../jobs/duplicates';
import { CLOCK, JobsService, originalLabel } from '../jobs/jobs.service';
import { readOutput } from '../learning/state';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { storedApply } from '../profile/profile.service';
import { readTexts } from '../skills/report-text';
import { SkillsView } from '../skills/skills-view';
import { newestRead } from '../skills/state';
import { storedObject } from '../stored-json';
import { jobResumeName } from './current';
import { answered, applied, askAi, draftIn, itChanged, keptOff, matchOf, mayLand, mustBeOn, mySkills, places, profileOf, putBack, recordOf, skillNames, stillRead, storedMatches, warnNotSaved, whyFailed } from './draft-run';
import { asCall, askedFor, askInput, askSaid } from './job-ask';
import { arrange } from './job-document';
import { answerFact, checkedFacts, withFound } from './job-facts';
import { fromJobReply, jobPromptInput, type SentLine } from './job-proposal';
import { openFigure } from './job-check';
import { answerTerm, boxOf, sayYes, shownOf } from './job-put';
import { jobTerms } from './job-terms';
import { outdatedOf, stillOut, type Sheet } from './outdated';
import { headerIn, Kept, plain, rebuilt } from './kept';
import { personOf, ResumesService, type As, type JobDoc } from './resumes.service';
import { deleteWords, isLocked, lastSent, lockedJobs, sentFile } from './sent';
import { buildContext } from './wording-check';
import { toWord, WORD, wordName } from './word';
import { applyPut, rebase, recheck } from './wording-draft';

const NO_POST = 'Create resume needs the job post. It is not read yet.';
const FOLDED = 'This link is another post of a job you have. Make the resume on that job.';
const BEING_READ = 'Your resume is being read.';
const MAKING = 'This resume is already being made.';
const APPROVING = 'This resume is being approved.';
const ASKING = 'A change is being made.';
const SENT = 'This resume was sent, so it cannot be changed.';
const UNREADABLE = 'The resume could not be read. Delete it and create it again.';

type Built = Extract<JobDoc, { doc: ResumeDoc }>;
type Made = Exclude<ReturnType<ResumesService['docNow']>, { load: unknown }>;
type Context = ReturnType<JobResumeService['context']>;
/** What an approved copy keeps beside its words: the draft as approved, for Changes and Edit. */
type Approved = Sheet & { gaps: Built['gaps'] };
/** What Undo takes back. Approve's `at` is also the approved row's time as it left it. */
type Slot =
  | { was: 'approve'; at: number; row: Omit<typeof resumes.$inferSelect, 'approvedPdf'> | null }
  | { was: 'keep'; at: number };
export type Undo = Pick<Slot, 'was' | 'at'>;

/** No PDF: `undo_pdf` is read by Undo alone. */
const DRAFT = {
  jobId: resumeDrafts.jobId, state: resumeDrafts.state, error: resumeDrafts.error, draftJson: resumeDrafts.draftJson, recordVersion: resumeDrafts.recordVersion,
  undoJson: resumeDrafts.undoJson, findingAt: resumeDrafts.findingAt, updatedAt: resumeDrafts.updatedAt,
};
const APPROVED = { jobId: resumes.jobId, approvedJson: resumes.approvedJson, draftJson: resumes.draftJson, approvedAt: resumes.approvedAt, updatedAt: resumes.updatedAt, fileCleanedAt: resumes.fileCleanedAt };
type ApprovedRow = { fileCleanedAt: Date | null; jobId: number | null; approvedJson: string; draftJson: string | null; approvedAt: Date; updatedAt: Date };
type DraftRow = NonNullable<ReturnType<JobResumeService['draftRow']>>;

const docOf = (row: ApprovedRow) => ResumeDoc.safeParse(storedObject(row.approvedJson)).data ?? null;
/** Null for a row that cannot be read: nothing is then claimed about it, and the others stand. */
const sheetOf = (row: ApprovedRow): Approved | null => {
  const doc = docOf(row);
  const kept = Kept.safeParse(storedObject(row.draftJson)).data;
  return doc && kept ? { ...kept, doc } : null;
};
/** What the person can change in a draft's words; a check mark is no edit. */
const content = ({ changes, missing }: WordingDraft) => ({ changes: changes.map((c) => ({ ...c, checked: null, aiAsk: undefined, before: undefined, yours: undefined })), missing });

/** One resume for one job (backlog 248): each job's own `resume_drafts` and `resumes` rows. A run lives while its own `AbortController`
 * is in `runs` and not aborted; only it may write the row. Making and Approve write no record and no profile (I3); a save's +, x and
 * "Yes" do (design 6.3). */
@Injectable()
export class JobResumeService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('job-resume');
  private readonly runs = new Map<number, AbortController>();
  private readonly approving = new Set<number>();
  /** The one "Ask for a change" a job may have out (backlog 250). It writes only while its controller is here and not aborted. */
  private readonly asking = new Map<number, AbortController>();
  /** `outdatedOf` per job, while what it was read from is the same. */
  private readonly outdated = new Map<number, { key: string; value: Outdated | null }>();
  /** The look in the context folders a job may have out (backlog 300): as `asking`. */
  private readonly looking = new Map<number, AbortController>();
  timeoutMs = TIMEOUT_MS.jobResume;
  askTimeoutMs = TIMEOUT_MS.resumeAsk;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly resumes: ResumesService,
    private readonly jobsService: JobsService,
    @Inject(PipelineService) private readonly pipeline: PipelineService,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    private readonly skills: SkillsView,
    @Inject(FOLDERS_FOR) private readonly foldersFor: FoldersFor,
  ) {}

  private get db() {
    return this.handle.db;
  }

  onModuleInit(): void {
    this.db.update(resumeDrafts).set({ findingAt: null, state: 'failed', error: 'Stopped by a restart.', updatedAt: new Date(this.now()) }).where(and(isNotNull(resumeDrafts.jobId), isNotNull(resumeDrafts.findingAt))).run();
  }

  onModuleDestroy(): void {
    for (const ac of [...this.runs.values(), ...this.asking.values(), ...this.looking.values()]) ac.abort();
  }

  draftRow(jobId: number) {
    return this.db.select(DRAFT).from(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).get();
  }

  private approvedRow(jobId: number): ApprovedRow | undefined {
    return this.db.select(APPROVED).from(resumes).where(eq(resumes.jobId, jobId)).get();
  }

  private write(jobId: number, set: Partial<typeof resumeDrafts.$inferInsert>): void {
    this.db.insert(resumeDrafts).values({ updatedAt: new Date(this.now()), ...set, jobId }).onConflictDoUpdate({ target: resumeDrafts.jobId, set }).run();
  }

  /** The switch is on and the job is there. */
  private known(jobId: number): void {
    mustBeOn(this.handle);
    if (!this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId)).get()) throw new NotFoundException('No such job.');
  }

  /** A sent resume takes no write (backlog 249). Delete, Keep, Reopen and Undo wait for an Approve's print. */
  private free(jobId: number): void {
    if (isLocked(this.handle, jobId)) throw new ConflictException(SENT);
    if (this.approving.has(jobId)) throw new ConflictException(APPROVING);
  }

  private post(jobId: number) {
    return readOutput(newestRead(this.handle, jobId));
  }

  /** The post's box terms with nothing kept off, for the ones an earlier x kept out of the draft. */
  private asks(jobId: number, base: Built) {
    const match = matchOf(this.handle, jobId);
    const { held, missing } = jobTerms({ text: plain(base.rendered), match, technologies: this.post(jobId)?.technologies ?? [], skills: mySkills(this.handle, this.now()), dismissed: [] });
    return [...held, ...missing];
  }

  /** The general document, or why there is none. */
  private async base(): Promise<Built> {
    const base = await this.resumes.jobDoc();
    mustBeOn(this.handle);
    if ('cannot' in base) throw new ConflictException(base.cannot.reason ?? BEING_READ);
    return base;
  }

  /** The stored record and what a draft is checked against on it. It parses every stored match: once per call, and only when needed. */
  private context(base: Built) {
    const career = readCareer(this.handle);
    const record = recordOf(career);
    return { career, record, ctx: this.checkOn(base.doc, record) };
  }

  /** What a job's lines are checked against, as at Make. */
  private checkOn(doc: ResumeDoc, record: Career) {
    return buildContext(doc, record, storedMatches(this.handle).map((m) => m.match), skillNames(mySkills(this.handle, this.now())));
  }

  /** A draft's document on a record. Synchronous: the upload's emphasis was read for the general one. */
  private build(draft: WordingDraft, record: Career) {
    const made = applied(record, draft);
    const built = this.resumes.docNow(made.career, (doc) => arrange(doc, draft.changes, made.ids, made.career));
    if ('load' in built) throw itChanged();
    return { built, record: made.career, ids: made.ids };
  }

  /** A draft brought up to today's record, and its document. */
  private today(draft: WordingDraft, { record, ctx }: Context) {
    const next = rebase(draft, ctx);
    return { ...next, ...this.build(next.draft, record) };
  }

  /** Where a document that cannot be built is a 409 with its reason. */
  private sure({ built }: { built: Made }): Built {
    if ('state' in built) throw new ConflictException(built.reason ?? BEING_READ);
    return built;
  }

  /** `outdatedOf` for an approved row; null when nothing differs or nothing can be told. */
  private outdatedFor(row: ApprovedRow, base: JobDoc, context: () => Context): Outdated | null {
    if ('cannot' in base) return null;
    const jobId = row.jobId!;
    const p = profileOf(this.handle);
    const career = readCareer(this.handle);
    // The upload's own text needs no part here: a document is only built while its hash is `resumeHash`.
    const key = [career.version, career.resumeHash, p.applyJson, p.linkedinName, row.updatedAt.getTime()].join('\n');
    const kept = this.outdated.get(jobId);
    if (kept?.key === key) return kept.value;
    const approved = sheetOf(row);
    if (!approved) return null;
    const on = context();
    const { draft, removed, built, ids } = this.today(stillOut(approved.draft, on.ctx.lines), on);
    const value = outdatedOf(approved, 'state' in built ? null : { doc: built.doc, contact: built.rendered.contact, ids, draft, dropped: removed, record: on.ctx.record });
    if (value === undefined) return null;
    this.outdated.set(jobId, { key, value });
    return value;
  }

  /** One call's context, read when first asked for. */
  private lazyContext(base: JobDoc): () => Context {
    let read: Context | undefined;
    // Asked for only with a document.
    return () => (read ??= this.context(base as Built));
  }

  async list(): Promise<JobResumeRow[]> {
    mustBeOn(this.handle);
    const base = await this.resumes.jobDoc();
    mustBeOn(this.handle);
    const label = (jobId: number) => originalLabel(this.db, jobId) ?? { company: '', title: '' };
    const rows = new Map<number, JobResumeRow>();
    const context = this.lazyContext(base);
    for (const a of this.db.select(APPROVED).from(resumes).where(isNotNull(resumes.jobId)).all()) {
      rows.set(a.jobId!, { jobId: a.jobId!, ...label(a.jobId!), state: 'approved', at: a.approvedAt.toISOString(), outdated: this.outdatedFor(a, base, context) });
    }
    for (const d of this.db.select(DRAFT).from(resumeDrafts).where(isNotNull(resumeDrafts.jobId)).all()) {
      const state = this.stateOf(d, rows.has(d.jobId!));
      if (state === 'none' || state === 'approved') continue;
      rows.set(d.jobId!, { jobId: d.jobId!, ...label(d.jobId!), state, at: d.updatedAt.toISOString(), outdated: rows.get(d.jobId!)?.outdated ?? null });
    }
    // Whatever else its rows hold, one that went out is the sent copy.
    for (const [jobId, at] of lockedJobs(this.handle)) rows.set(jobId, { jobId, ...label(jobId), state: 'sent', at: at.toISOString(), outdated: null });
    const done = new Set(this.db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.status, 'done'), inArray(jobs.id, [...rows.keys()]))).all().map((j) => j.id));
    return [...rows.values()].map((r) => (done.has(r.jobId) ? { ...r, done: true as const } : r)).sort((a, b) => b.at.localeCompare(a.at) || b.jobId - a.jobId);
  }

  private stateOf(row: DraftRow | undefined, approved: boolean): JobResumeState {
    if (row?.findingAt) return 'making';
    if (row?.state === 'ready') return draftIn(row.draftJson) ? 'draft' : 'failed';
    if (approved) return 'approved';
    return row?.state === 'failed' ? 'failed' : 'none';
  }

  /** A ready draft is brought up to the record here, and saved. Nothing is printed. */
  async get(jobId: number): Promise<JobResumeView> {
    this.known(jobId);
    const base = await this.resumes.jobDoc();
    this.known(jobId);
    // No await from here: nothing lands between a row's read and its write.
    const row = this.draftRow(jobId);
    const approved = this.approvedRow(jobId);
    const locked = isLocked(this.handle, jobId);
    const state = locked ? 'sent' : this.stateOf(row, !!approved);
    const sheet = approved && sheetOf(approved);
    let cannot: JobResumeView['cannot'] = 'cannot' in base ? base.cannot : null;
    if (foldsOf(this.handle).has(jobId)) cannot = { reason: FOLDED, action: null };
    if (!cannot && (state === 'none' || state === 'failed') && !this.post(jobId)) cannot = { reason: NO_POST, action: null };
    let review: ReviewView | null = null;
    let edited = false;
    const context = this.lazyContext(base);
    if (state === 'draft' && !('cannot' in base)) {
      const on = context();
      const { career, record, ctx } = on;
      const { draft: next, removed, built, ids } = this.today(draftIn(row!.draftJson)!, on);
      // The time moves with it: a window that read the record before cannot save, or say "Yes", over what it did not see.
      let { updatedAt } = row!;
      if (removed || career.version !== row!.recordVersion) this.write(jobId, { draftJson: JSON.stringify(next), recordVersion: career.version, updatedAt: (updatedAt = new Date(this.now())) });
      if ('state' in built) cannot = { reason: built.reason, action: built.action };
      else {
        review = { state: 'ready', updatedAt: updatedAt.getTime(), draft: shownOf(next, record, this.asks(jobId, base), keptOff(this.handle)), doc: built.doc, contact: built.rendered.contact, hash: built.rendered.hash, ids, gaps: built.gaps, general: base.doc, ...places(base.doc, ctx) };
        // A copy that cannot be read has no draft to compare: Keep then asks.
        edited = !!approved && (!sheet || !isDeepStrictEqual(content(next), content(rebase(sheet.draft, ctx).draft)));
      }
    }
    const { company, title } = originalLabel(this.db, jobId) ?? { company: '', title: '' };
    const slot = row && !row.findingAt && !locked ? (storedObject<Slot>(row.undoJson) as Slot | undefined) : undefined;
    return {
      jobId, company, title, state, error: state !== 'failed' ? null : row!.state === 'ready' ? UNREADABLE : row!.error, ...(state === 'failed' && row!.state === 'ready' && { unreadable: true as const }), cannot, review, edited,
      sent: this.sentView(jobId),
      approved: approved && !locked ? {
        at: approved.approvedAt.toISOString(), doc: sheet?.doc ?? docOf(approved), draft: sheet?.draft ?? null, ids: sheet?.ids ?? {},
        contact: sheet?.contact ?? null, gaps: sheet?.gaps ?? [], outdated: this.outdatedFor(approved, base, context), ...(approved.fileCleanedAt && { cleaned: true as const }),
      } : null,
      same: this.jobsService.appliedAtCompany(jobId),
      undo: slot ? { was: slot.was, at: slot.at } : null,
      ...(this.asking.has(jobId) && { asking: true as const }),
      ...(this.looking.has(jobId) && { looking: true as const }),
      ...(state === 'draft' && this.useFolders() && { folders: true as const }),
    };
  }

  /** What the employer has: the newest copy that went out, as it was. `copy` null: an uploaded file, or words that cannot be read. */
  private sentView(jobId: number): JobResumeView['sent'] {
    const row = lastSent(this.handle, jobId);
    if (!row) return null;
    const doc = ResumeDoc.safeParse(storedObject(row.docJson)).data;
    const own = Kept.safeParse(storedObject(row.draftJson)).data;
    const contact = own?.contact ?? (doc && headerIn(row.text, doc));
    return {
      id: row.id, at: row.sentAt!.toISOString(), source: row.source, name: row.name, ...(row.fileCleanedAt && { cleaned: true as const }),
      copy: doc && contact ? { doc, contact, draft: own?.draft ?? null, ids: own?.ids ?? {}, gaps: own?.gaps ?? [] } : null,
    };
  }

  /** How the job's approved copy differs from today's record (backlog 249); null also when it cannot be told. */
  async outOfDate(jobId: number): Promise<Outdated | null> {
    const base = await this.resumes.jobDoc();
    const row = this.approvedRow(jobId);
    return row ? this.outdatedFor(row, base, this.lazyContext(base)) : null;
  }

  private name(jobId: number): string {
    return jobResumeName(storedApply(profileOf(this.handle).applyJson).fullName, originalLabel(this.db, jobId)?.company ?? '', jobId);
  }

  /** Everything after the await is synchronous, so two calls cannot both start a run. */
  async make(jobId: number): Promise<JobResumeView> {
    this.known(jobId);
    const startable = () => {
      if (foldsOf(this.handle).has(jobId)) throw new ConflictException(FOLDED);
      this.free(jobId);
      const row = this.draftRow(jobId);
      if (row?.findingAt) throw new ConflictException(MAKING);
      if (row?.state === 'ready' || this.approvedRow(jobId)) throw new ConflictException('This job has a resume already.');
    };
    startable();
    await this.base();
    this.known(jobId);
    startable();
    if (!this.post(jobId)) throw new ConflictException(NO_POST);
    const at = new Date(this.now());
    // A deleted one stays said until there is a draft again: Stop must not lose it (`deleteWords`).
    const state = this.draftRow(jobId)?.state === 'deleted' ? 'deleted' as const : 'none' as const;
    this.write(jobId, { findingAt: at, state, error: null, draftJson: null, undoJson: null, undoPdf: null, updatedAt: at });
    const ac = new AbortController();
    this.runs.set(jobId, ac);
    void this.run(jobId, ac.signal).catch(warnNotSaved(this.log, 'job-resume-not-saved'));
    return this.get(jobId);
  }

  async stop(jobId: number): Promise<JobResumeView> {
    this.known(jobId);
    if (!this.draftRow(jobId)?.findingAt) throw new ConflictException('Nothing is being made.');
    this.halt(jobId);
    if (this.draftRow(jobId)!.state === 'deleted') this.write(jobId, { findingAt: null, updatedAt: new Date(this.now()) });
    else this.db.delete(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).run();
    return this.get(jobId);
  }

  private halt(jobId: number): void {
    for (const out of [this.runs, this.asking, this.looking]) {
      out.get(jobId)?.abort();
      out.delete(jobId);
    }
  }

  /** What one call is made from, read at once. */
  private material(jobId: number, base: Built) {
    const career = readCareer(this.handle);
    const record = recordOf(career);
    const p = profileOf(this.handle);
    const post = this.post(jobId);
    if (!post) throw new Error(NO_POST);
    const matches = storedMatches(this.handle);
    const match = matches.find((m) => m.jobId === jobId)?.match ?? null;
    const skills = mySkills(this.handle, this.now());
    const ctx = buildContext(base.doc, record, matches.map((m) => m.match), skillNames(skills));
    const terms = jobTerms({ text: plain(base.rendered), match, technologies: post.technologies, skills, dismissed: keptOff(this.handle) });
    const source = sourceText(p.resumeText!, 'resume', personOf(p));
    const city = storedApply(p.applyJson).city ?? null;
    return { career, record, ctx, terms, source, city, prompt: jobPromptInput({ post: postText(post), match, career: record, ctx, terms, source, city }) };
  }

  private async run(jobId: number, signal: AbortSignal): Promise<void> {
    const started = this.now();
    try {
      const base = await this.resumes.jobDoc();
      if ('cannot' in base) throw new Error(base.cannot.reason ?? BEING_READ);
      signal.throwIfAborted();
      // One synchronous read of everything the proposal is made from.
      const { career, ctx, terms, prompt: { input, sent, offers } } = this.material(jobId, base);
      const { output: reply, costUsd } = await askAi({
        models: this.models, pipeline: this.pipeline, task: 'jobResume', prompt: prompts.jobResume(input), schema: JobResumeCall, signal, ms: this.timeoutMs,
        refused: () => this.log.warn({ event: 'job-resume-reply-refused' }),
      });
      // No await from here to the write: a stopped run writes nothing.
      if (signal.aborted) return;
      const { draft, dropped } = fromJobReply({ reply, terms, ctx, offers, sent, newId: randomUUID });
      this.log.log({ event: 'job-resume-checked', ...dropped });
      this.land(jobId, draft, career);
      this.runs.delete(jobId);
      if (this.useFolders()) void this.look(jobId).catch(warnNotSaved(this.log, 'job-resume-facts-not-saved'));
      this.log.log({ event: 'job-resume-made', terms: draft.terms.length, changes: draft.changes.length, missing: draft.missing.length, ms: this.now() - started, costUsd });
    } catch (e) {
      if (signal.aborted) return;
      const { why, kind } = whyFailed(e);
      // An update, not an upsert: a row that is gone stays gone.
      this.db.update(resumeDrafts).set({ findingAt: null, state: 'failed', error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.`, updatedAt: new Date(this.now()) }).where(eq(resumeDrafts.jobId, jobId)).run();
      this.log.warn({ event: 'job-resume-failed', kind, ms: this.now() - started });
    }
  }

  /** The switch is on for the resume maker, whether or not the folders can be read now. */
  private useFolders(): boolean {
    const { servers, refused } = this.foldersFor('resume');
    return refused || servers.length > 0;
  }

  /** Starts a look in the context folders for what this job's post asks for and the record does not say. The draft can be worked on meanwhile. */
  async lookAgain(jobId: number): Promise<JobResumeView> {
    this.known(jobId);
    this.free(jobId);
    if (!this.useFolders()) throw new ConflictException('The resume maker may not use your context folders. Switch them on in Settings.');
    if (!this.readyDraft(jobId)) throw itChanged();
    if (!this.looking.has(jobId)) void this.look(jobId).catch(warnNotSaved(this.log, 'job-resume-facts-not-saved'));
    return this.get(jobId);
  }

  async stopLook(jobId: number): Promise<JobResumeView> {
    this.known(jobId);
    const ac = this.looking.get(jobId);
    if (ac) {
      ac.abort();
      this.looking.delete(jobId);
      this.keepFacts(jobId, 'stopped', []);
    }
    return this.get(jobId);
  }

  /** What a look came to, on the draft as it stands now. Its time stays: a window that is open may go on saving over it. */
  private keepFacts(jobId: number, state: FolderFacts['state'], items: FolderFact[]): void {
    const ready = this.readyDraft(jobId);
    if (!ready || isLocked(this.handle, jobId)) return;
    const draft = { ...ready.draft, folders: withFound(ready.draft.folders, state, items) };
    this.db.update(resumeDrafts).set({ draftJson: JSON.stringify(draft) }).where(eq(resumeDrafts.jobId, jobId)).run();
  }

  private async look(jobId: number): Promise<void> {
    const ac = new AbortController();
    this.looking.set(jobId, ac);
    const started = this.now();
    try {
      const { servers } = this.foldersFor('resume');
      if (!servers.length) throw new Error('The context folders cannot be read.');
      const base = await this.base();
      const { record, ctx, source, city, prompt: { input } } = this.material(jobId, base);
      const use = new FolderUse();
      const { output: reply, costUsd } = await askAi({
        models: withFolders(this.models, 'resumeFacts', { servers, use }), pipeline: this.pipeline, task: 'resumeFacts', schema: ResumeFactsCall, signal: ac.signal, ms: TIMEOUT_MS.resumeFacts,
        prompt: prompts.resumeFacts({ post: input.post, jobs: input.jobs, lines: input.lines.map(({ job, text }) => ({ job, text })), calls: servers[0].calls }),
        refused: () => this.log.warn({ event: 'job-resume-facts-refused' }),
      });
      // Only what it read: a quote from any other file proves nothing.
      const named = [...new Set(reply.facts.map((f) => f.path))].filter((p) => use.read.has(p));
      const texts = await readTexts(servers.flatMap((s) => s.folders ?? []), named, ac.signal);
      if (ac.signal.aborted) return;
      const { items, dropped } = checkedFacts({ reply, use, texts, post: input.post, record, ctx, source, city, newId: randomUUID });
      this.log.log({ event: 'job-resume-facts', ...dropped, found: items.length, read: use.read.size, ms: this.now() - started, costUsd });
      if (!use.any && use.failed) throw new Error('The context folders gave an error.');
      this.keepFacts(jobId, items.length ? 'found' : 'none', items);
    } catch (e) {
      if (ac.signal.aborted) return;
      this.log.warn({ event: 'job-resume-facts-failed', kind: whyFailed(e).kind, ms: this.now() - started });
      this.keepFacts(jobId, 'failed', []);
    } finally {
      if (this.looking.get(jobId) === ac) this.looking.delete(jobId);
    }
  }

  /** Yes, "Leave it out", or the Undo of either, on one found fact: the record and the draft, all or nothing. */
  async answerFact(jobId: number, fact: string, { updatedAt, answer }: FolderFactAnswer): Promise<JobResumeView> {
    this.known(jobId);
    this.free(jobId);
    const base = await this.base();
    this.known(jobId);
    this.free(jobId);
    // No await from here.
    this.db.transaction(() => {
      stillRead(this.handle);
      const ready = this.readyDraft(jobId);
      if (!ready) throw itChanged();
      if (ready.row.updatedAt.getTime() !== updatedAt) throw new ConflictException(WORDING_REFUSED.otherWindow);
      const { career, record, ctx } = this.context(base);
      const { draft } = rebase(ready.draft, ctx);
      const written = answerFact(draft, record, fact, answer, ctx, randomUUID, this.now());
      if (written) saveCareer(this.handle, written);
      // A draft that cannot be shown is not written.
      this.sure(this.build(draft, written ?? record));
      this.write(jobId, { draftJson: JSON.stringify(draft), recordVersion: written ? readCareer(this.handle).version : career.version, updatedAt: new Date(this.now()) });
    });
    return this.get(jobId);
  }

  /** "Ask for a change" (backlog 250): the AI's answer to one request, on the draft as it stands when the answer comes. It answers when that
   * is done; the window may go on, or close, meanwhile. */
  async ask(jobId: number, { updatedAt, text }: { updatedAt: number; text: string }): Promise<JobResumeAsked> {
    this.known(jobId);
    const askable = () => {
      this.free(jobId);
      if (this.asking.has(jobId)) throw new ConflictException(ASKING);
      const ready = this.readyDraft(jobId);
      if (!ready) throw itChanged();
      if (ready.row.updatedAt.getTime() !== updatedAt) throw new ConflictException(WORDING_REFUSED.otherWindow);
      return ready.draft;
    };
    askable();
    const base = await this.base();
    this.known(jobId);
    const draft = askable();
    const ac = new AbortController();
    this.asking.set(jobId, ac);
    const started = this.now();
    let answer: Omit<JobResumeAsked, 'view'>;
    try {
      const { career, record, source, city, prompt } = this.material(jobId, base);
      const made = this.build(draft, record);
      const input = askInput({ request: text, base: prompt, draft, made: { doc: this.sure(made).doc, record: made.record, ids: made.ids }, source, city });
      const { output: reply, costUsd } = await askAi({
        models: this.models, pipeline: this.pipeline, task: 'resumeAsk', prompt: prompts.resumeAsk(input), schema: ResumeAskCall, signal: ac.signal, ms: this.askTimeoutMs,
        refused: () => this.log.warn({ event: 'job-resume-ask-refused' }),
      });
      ac.signal.throwIfAborted();
      const now = await this.base();
      ac.signal.throwIfAborted();
      // No await from here to the write.
      const { dropped, landed, ...said } = this.landAsk(jobId, now, { reply, text, career, sent: prompt.sent });
      this.log.log({ event: 'job-resume-asked', ...dropped, landed: landed.length, no: reply.no, ms: this.now() - started, costUsd });
      answer = { ...said, done: landed.length > 0 };
    } catch (e) {
      if (ac.signal.aborted) answer = { said: 'Stopped. Nothing changed.', show: null, done: false };
      else {
        const { why, kind } = whyFailed(e);
        this.log.warn({ event: 'job-resume-ask-failed', kind, ms: this.now() - started });
        answer = { said: `${why.charAt(0).toUpperCase()}${why.slice(1)}. Nothing changed.`, show: null, done: false };
      }
    } finally {
      if (this.asking.get(jobId) === ac) this.asking.delete(jobId);
    }
    return { ...answer, view: await this.get(jobId) };
  }

  /** The reply on the stored draft, which may have been edited since it was sent: read, checked and written at once. */
  private landAsk(jobId: number, base: Built, { reply, text, career, sent }: { reply: ResumeAskCall; text: string; career: CareerRow; sent: SentLine[] }) {
    return this.db.transaction(() => {
      mayLand(this.handle, career);
      this.free(jobId);
      const ready = this.readyDraft(jobId);
      if (!ready) throw itChanged();
      const now = this.material(jobId, base);
      const { draft } = rebase(ready.draft, now.ctx);
      const out = fromJobReply({ reply: asCall(reply), terms: now.terms, ctx: now.ctx, offers: now.prompt.offers, sent, newId: randomUUID, over: { draft, reason: askedFor(text), backs: reply.backs } });
      // Built before it is kept: a draft that cannot be shown is not written.
      if (out.landed.length) {
        this.sure(this.build(out.draft, now.record));
        this.write(jobId, { draftJson: JSON.stringify(out.draft), recordVersion: now.career.version, updatedAt: new Date(this.now()) });
      }
      return { ...askSaid(reply, out), dropped: out.dropped, landed: out.landed };
    });
  }

  /** Ends the request that is out; its own answer says so. */
  async stopAsk(jobId: number): Promise<JobResumeView> {
    this.known(jobId);
    this.asking.get(jobId)?.abort();
    this.asking.delete(jobId);
    return this.get(jobId);
  }

  /** The draft lands unless the switch went off or the upload changed meanwhile. */
  private land(jobId: number, draft: WordingDraft, from: CareerRow): void {
    this.db.transaction(() => {
      mayLand(this.handle, from);
      const at = new Date(this.now());
      this.db.update(resumeDrafts).set({ draftJson: JSON.stringify(draft), state: 'ready', recordVersion: from.version, findingAt: null, error: null, madeAt: at, updatedAt: at })
        .where(eq(resumeDrafts.jobId, jobId)).run();
    });
  }

  /** The job's row and draft, while a draft is ready and no run is out. */
  private readyDraft(jobId: number) {
    const row = this.draftRow(jobId);
    const draft = row?.state === 'ready' && !row.findingAt ? draftIn(row.draftJson) : null;
    return draft ? { row: row!, draft } : null;
  }

  /** The job's draft, ready and as the caller saw it. */
  private shownDraft(jobId: number, updatedAt: number): WordingDraft {
    const ready = this.readyDraft(jobId);
    if (!ready || ready.row.updatedAt.getTime() !== updatedAt) throw itChanged();
    answered(ready.draft);
    return ready.draft;
  }

  /** The review's save: the person's lines, the one answer pressed and "Yes, add it to my record", with what those write outside
   * the draft, all or nothing. */
  async put(jobId: number, { answer, yes, ...words }: JobResumePut): Promise<JobResumeView> {
    this.known(jobId);
    this.free(jobId);
    const base = await this.base();
    this.known(jobId);
    this.free(jobId);
    // No await from here: nothing lands between a check and its write.
    this.db.transaction(() => {
      stillRead(this.handle);
      const ready = this.readyDraft(jobId);
      if (!ready) throw itChanged();
      const { row, draft: stored } = ready;
      if (row.updatedAt.getTime() !== words.updatedAt) throw new ConflictException(WORDING_REFUSED.otherWindow);
      // "Yes" writes the lines it showed: not after the record changed under them.
      const { career, ctx } = this.context(base);
      if (yes && row.recordVersion !== career.version) throw itChanged();
      const { draft } = rebase(stored, ctx);
      const blocked = (c: WordingChange) => !!openFigure(recordOf(readCareer(this.handle)), c);
      const next = applyPut(draft, { ...words, missing: [] }, ctx, randomUUID, {
        blocked,
        answer: answer
          ? (d) => answerTerm(d, answer, boxOf(draft, this.asks(jobId, base), keptOff(this.handle)), ctx, randomUUID,
              { h: this.handle, skills: this.skills, technologies: this.post(jobId)?.technologies ?? [], now: this.now() })
          : undefined,
      });
      if (yes) {
        const written = sayYes(next, recordOf(readCareer(this.handle)), yes);
        saveCareer(this.handle, written);
        // A record the general resume cannot be built from is not saved.
        const general = this.resumes.docNow(written);
        if ('load' in general) throw itChanged();
        if ('state' in general) throw new ConflictException(general.reason ?? BEING_READ);
        recheck(next, structuredClone(next), new Set(next.changes.filter((c) => c.ask?.ok).map((c) => c.id)), this.checkOn(general.doc, written), { blocked });
        // Words asked beside the figure are confirmed with it.
        const said = next.changes.find((c) => c.id === yes.id);
        if (said?.ask) said.ask.ok = true;
        delete said?.before;
      }
      this.write(jobId, { draftJson: JSON.stringify(next), recordVersion: readCareer(this.handle).version, updatedAt: new Date(this.now()) });
    });
    return this.get(jobId);
  }

  /** The draft's print into the job's approved copy, only as shown (I4). The record and the profile are not written (I3). */
  async approve(jobId: number, shown: { updatedAt: number; hash: string }): Promise<JobResumeView> {
    this.known(jobId);
    this.free(jobId);
    // It would be approved without the change that was asked for.
    if (this.asking.has(jobId)) throw new ConflictException(ASKING);
    this.approving.add(jobId);
    try {
      const draft = this.shownDraft(jobId, shown.updatedAt);
      // For its refusals: the switch, and a general resume that cannot be built.
      await this.base();
      const made = this.build(draft, recordOf(readCareer(this.handle)));
      const built = this.sure(made);
      if (built.rendered.hash !== shown.hash) throw itChanged();
      const print = await this.resumes.printOf(built.rendered, made.record);
      // The general document again: the upload may have been read anew meanwhile.
      this.commit(jobId, shown, print, await this.resumes.jobDoc());
    } finally {
      this.approving.delete(jobId);
    }
    return this.get(jobId);
  }

  /** Synchronous: nothing lands between what is compared and what is written. */
  private commit(jobId: number, shown: { updatedAt: number; hash: string }, print: { pdf: Buffer; pages: number }, base: JobDoc): void {
    this.db.transaction(() => {
      stillRead(this.handle);
      if (isLocked(this.handle, jobId)) throw new ConflictException(SENT);
      const stored = this.shownDraft(jobId, shown.updatedAt);
      if ('cannot' in base) throw itChanged();
      const next = this.today(stored, this.context(base));
      answered(next.draft);
      // The hash is of the rebased draft: a line that changed under a change prints other words, and is refused (I5).
      const built = this.sure(next);
      const { ids } = next;
      if (built.rendered.hash !== shown.hash) throw itChanged();
      const prior = this.db.select().from(resumes).where(eq(resumes.jobId, jobId)).get();
      const at = new Date(this.now());
      const sheet: Omit<Approved, 'doc'> = { draft: { ...next.draft, removed: 0 }, ids, contact: built.rendered.contact, gaps: built.gaps };
      const row = { approvedJson: JSON.stringify(built.doc), approvedText: plain(built.rendered), approvedPdf: print.pdf, approvedHash: shown.hash, draftJson: JSON.stringify(sheet), approvedAt: at, updatedAt: at, fileCleanedAt: null };
      this.db.insert(resumes).values({ ...row, jobId }).onConflictDoUpdate({ target: resumes.jobId, set: row }).run();
      const { approvedPdf, ...before } = prior ?? {};
      const slot = { was: 'approve', at: at.getTime(), row: prior ? before : null };
      this.write(jobId, { state: 'approved', error: null, undoJson: JSON.stringify(slot), undoPdf: approvedPdf ?? null, updatedAt: at });
    });
    this.log.log({ event: 'job-resume-approved', pages: print.pages });
  }

  /** Takes back the Approve or Keep the caller's message names, and no newer one. */
  async undo(jobId: number, sent: Undo): Promise<JobResumeView> {
    this.known(jobId);
    this.free(jobId);
    this.db.transaction(() => {
      const row = this.draftRow(jobId);
      const slot = storedObject<Slot>(row?.undoJson) as Slot | undefined;
      if (row?.state !== 'approved' || slot?.was !== sent.was || slot.at !== sent.at) throw itChanged();
      if (slot.was === 'approve') {
        if (this.approvedRow(jobId)?.approvedAt.getTime() !== slot.at) throw itChanged();
        const { pdf } = this.db.select({ pdf: resumeDrafts.undoPdf }).from(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).get()!;
        putBack(this.handle, eq(resumes.jobId, jobId), slot.row, pdf);
      }
      this.write(jobId, { state: 'ready', undoJson: null, undoPdf: null, updatedAt: new Date(this.now()) });
    });
    return this.get(jobId);
  }

  /** Edit and Update: the approved copy's draft on today's record, to review again. The copy stays. */
  async reopen(jobId: number): Promise<JobResumeView> {
    this.known(jobId);
    this.free(jobId);
    const base = await this.base();
    this.known(jobId);
    this.free(jobId);
    const approved = this.approvedRow(jobId);
    const row = this.draftRow(jobId);
    if (!approved || row?.findingAt) throw itChanged();
    if (row?.state === 'ready') throw new ConflictException('A newer draft is there already.');
    const { career, ctx } = this.context(base);
    const sheet = sheetOf(approved);
    if (!sheet) throw new ConflictException('The kept copy cannot be edited.');
    const { draft } = rebase(sheet.draft, ctx);
    delete draft.wrote;
    delete draft.stays;
    delete draft.folders;
    this.write(jobId, { state: 'ready', error: null, draftJson: JSON.stringify(draft), recordVersion: career.version, undoJson: null, undoPdf: null, updatedAt: new Date(this.now()) });
    return this.get(jobId);
  }

  /** The newer draft is dropped; Undo brings it back. */
  async keep(jobId: number): Promise<JobResumeView> {
    this.known(jobId);
    this.free(jobId);
    if (!this.approvedRow(jobId) || this.draftRow(jobId)?.state !== 'ready') throw itChanged();
    this.halt(jobId);
    const at = this.now();
    // The draft's words stay in its row for Undo; in this state nothing reads them.
    this.write(jobId, { state: 'approved', undoJson: JSON.stringify({ was: 'keep', at }), undoPdf: null, updatedAt: new Date(at) });
    return this.get(jobId);
  }

  /** All of it goes, the text too; a run is stopped first. `sent`: the caller was shown a sent one, and deletes that. */
  async delete(jobId: number, sent = false): Promise<JobResumeView> {
    this.known(jobId);
    if (!sent) this.free(jobId);
    const draft = this.draftRow(jobId);
    if (sent ? !isLocked(this.handle, jobId) : (!draft || draft.state === 'deleted') && !this.approvedRow(jobId)) throw itChanged();
    this.db.transaction(() => deleteWords(this.handle, jobId, new Date(this.now())));
    this.forget(jobId);
    this.log.log({ event: 'job-resume-deleted' });
    return this.get(jobId);
  }

  /** What was kept of a job's resume is deleted: nothing of it may land or be shown any more. */
  forget(jobId: number): void {
    this.halt(jobId);
    this.outdated.delete(jobId);
  }

  /** A kept copy's download: its file, or what its words make where that was cleaned up, or asked for in Word. */
  private async fileOf(as: As, { name, file, cleaned, docJson, draftJson, text }: { name: string; file: Buffer; cleaned: boolean; docJson: string | null; draftJson: string | null; text: string | null }): Promise<{ name: string; bytes: Buffer }> {
    if (as === 'pdf' && !cleaned) return { name, bytes: file };
    const made = rebuilt(docJson, draftJson, text);
    if (!made) throw new ConflictException('This file cannot be made from the kept words.');
    if (as === 'word') return { name: wordName(name), bytes: await toWord(made.doc, made.rendered.contact) };
    return { name, bytes: (await this.resumes.printOf(made.rendered)).pdf };
  }

  private approvedFile(jobId: number) {
    return this.db.select({ file: resumes.approvedPdf, fileCleanedAt: resumes.fileCleanedAt, docJson: resumes.approvedJson, draftJson: resumes.draftJson, text: resumes.approvedText, updatedAt: resumes.updatedAt })
      .from(resumes).where(eq(resumes.jobId, jobId)).get();
  }

  /** Prints the approved copy's file again when the clean-up deleted it, for a form that takes it now. What fails leaves it without. */
  async withFile(jobId: number): Promise<void> {
    const row = this.approvedFile(jobId);
    if (!row?.fileCleanedAt) return;
    try {
      const { bytes } = await this.fileOf('pdf', { ...row, name: '', cleaned: true });
      // Only into the copy it was printed from.
      this.db.update(resumes).set({ approvedPdf: bytes, fileCleanedAt: null }).where(and(eq(resumes.jobId, jobId), eq(resumes.updatedAt, row.updatedAt), isNotNull(resumes.fileCleanedAt))).run();
    } catch (e) {
      this.log.warn({ event: 'job-resume-not-printed-again', error: e instanceof Error ? e.name : typeof e });
    }
  }

  async pdf(jobId: number, of: 'draft' | 'approved', as: As = 'pdf'): Promise<{ name: string; bytes: Buffer }> {
    this.known(jobId);
    const none = () => new ConflictException('There is no PDF to download.');
    if (of === 'approved') {
      const row = this.approvedFile(jobId);
      if (!row) throw none();
      return this.fileOf(as, { ...row, name: this.name(jobId), cleaned: !!row.fileCleanedAt });
    }
    const base = await this.base();
    const ready = this.readyDraft(jobId);
    if (!ready) throw none();
    const made = this.today(ready.draft, this.context(base));
    answered(made.draft);
    const { doc, rendered } = this.sure(made);
    if (as === 'word') return { name: wordName(this.name(jobId)), bytes: await toWord(doc, rendered.contact) };
    const { pdf } = await this.resumes.printOf(rendered, made.record);
    mustBeOn(this.handle);
    return { name: this.name(jobId), bytes: pdf };
  }

  /** The file that went out, as it went; cleaned up, or in Word: the same words. */
  async sentFile(jobId: number, id: number, as: As = 'pdf'): Promise<{ mimeType: string; bytes: Buffer }> {
    this.known(jobId);
    const row = sentFile(this.handle, jobId, id);
    if (!row) throw new NotFoundException('There is no such sent resume.');
    const { bytes } = await this.fileOf(as, { ...row, cleaned: !!row.fileCleanedAt });
    return { mimeType: as === 'word' ? WORD : row.mimeType, bytes };
  }
}
