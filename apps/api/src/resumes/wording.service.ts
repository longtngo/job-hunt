import { prompts, ResumeWordingCall, WordingDraft, WORDING_REFUSED, type Career, type WordingPut, type WordingState, type WordingView } from '@jh/shared';
import { ConflictException, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { isNotNull, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { Models } from '../ai/models';
import { TIMEOUT_MS } from '../ai/tasks';
import { putCareer, readCareer, saveCareer, type CareerRow } from '../career/state';
import { sourceText } from '../career/text';
import type { DbHandle } from '../db/db';
import { resumeDrafts, resumes, skillMatches } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK } from '../jobs/jobs.service';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService, storedApply } from '../profile/profile.service';
import { hashOf } from '../skills/state';
import { storedObject } from '../stored-json';
import { answered, applied, askAi, draftIn, itChanged, keptOff, mayLand, mustBeOn, mySkills, places, profileOf, putBack, recordOf, skillNames, stillRead, storedMatches, warnNotSaved, whyFailed } from './draft-run';
import { plain } from './kept';
import { toWord, wordName } from './word';
import { personOf, ResumesService, type As, type Draft } from './resumes.service';
import { buildContext } from './wording-check';
import { applyPut, dismissed247, draftRecord, fromProposal, rebase } from './wording-draft';
import { findTerms } from './wording-find';
import { promptInput } from './wording-lines';

/** What Approve replaced. `version` is the record's and `wrote` the approved row's time, both as Approve left them. */
type Slot = { career: string | null; version: number; wrote: number; row: Omit<typeof resumes.$inferSelect, 'approvedPdf'> | null };

/** Wording suggestions for the general resume (backlog 247): the one `resume_drafts` row with no job. `findingAt` marks a live Find,
 * which alone may replace the draft; its reply is written only while its own signal is not aborted. */
@Injectable()
export class WordingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('resume-wording');
  /** The latest Find's stop. */
  private ac?: AbortController;
  /** Set while an Approve runs: a Find may not start under it. */
  approving = false;
  timeoutMs = TIMEOUT_MS.resumeWording;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly resumes: ResumesService,
    @Inject(PipelineService) private readonly pipeline: PipelineService,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    private readonly profiles: ProfileService,
  ) {}

  private get db() {
    return this.handle.db;
  }

  onModuleInit(): void {
    if (this.row()?.findingAt) this.end('failed', 'Stopped by a restart.');
  }

  onModuleDestroy(): void {
    this.ac?.abort();
  }

  private row() {
    return this.db.select().from(resumeDrafts).where(isNull(resumeDrafts.jobId)).get();
  }

  private write(set: Partial<typeof resumeDrafts.$inferInsert>): void {
    if (this.db.update(resumeDrafts).set(set).where(isNull(resumeDrafts.jobId)).run().changes) return;
    this.db.insert(resumeDrafts).values({ updatedAt: new Date(this.now()), ...set, jobId: null }).run();
  }

  /** A Find that lands nothing. The draft and its state stay; with no draft the state says how it ended. */
  private end(without: 'failed' | 'stopped', error: string | null): void {
    this.write({ findingAt: null, error, ...(!this.row()?.draftJson && { state: without }) });
  }

  /** No PUT, Approve or Undo under a Find. */
  private idle(): void {
    if (this.row()?.findingAt) throw new ConflictException(`${WORDING_REFUSED.finding} Stop to keep working on these.`);
  }

  private approvedAt(): number | undefined {
    return this.db.select({ at: resumes.approvedAt }).from(resumes).where(isNull(resumes.jobId)).get()?.at.getTime();
  }

  /** The Undo slot, while the upload, the record and the approved row are still what Approve left. */
  private undoSlot(row: { undoJson: string | null } | undefined, career: CareerRow): Slot | null {
    const slot = storedObject<Slot>(row?.undoJson) as Slot | null | undefined;
    return slot && hashOf(profileOf(this.handle).resumeText) === career.resumeHash && slot.version === career.version && slot.wrote === this.approvedAt() ? slot : null;
  }

  /** The print of the draft record, checked. */
  private async print(record: Career) {
    // The switch off meanwhile is told as a change (I16), not as a missing page.
    const d = await this.resumes.printed(record).catch((e: unknown) => {
      stillRead(this.handle);
      throw e;
    });
    if (d.pdf) return { ...d, pdf: d.pdf };
    // An upload changed meanwhile is no failed check.
    stillRead(this.handle);
    throw d.view.reason ? new ConflictException(`The printed resume did not pass its check: ${d.view.reason}`) : itChanged();
  }

  private needsMatches(): boolean {
    return !this.db.select({ id: skillMatches.jobId }).from(skillMatches).where(isNotNull(skillMatches.replyJson)).limit(1).get();
  }

  /** Off is a 404, from the general resume's own read. A ready draft is brought up to the record here, and saved unless a Find is
   * running. */
  async get(): Promise<WordingView> {
    const general = await this.resumes.draftOf();
    // No await from the row's read to the write: nothing lands between them.
    const row = this.row();
    const career = readCareer(this.handle);
    const stored = (row?.state ?? 'none') as WordingState; // the general one is never `deleted`
    const state = row?.findingAt ? 'finding' : stored;
    const record = general.doc && recordOf(career);
    const ctx = record && buildContext(general.doc!, record, [], []);
    let draft = draftIn(row?.draftJson);
    let made: ReturnType<typeof draftRecord> | undefined;
    // An approved draft is already in the record: it keeps its changes for Undo.
    if (draft && row!.state === 'ready' && ctx) {
      const next = rebase(draft, ctx);
      draft = next.draft;
      if (!row!.findingAt && (next.removed || career.version !== row!.recordVersion)) this.write({ draftJson: JSON.stringify(draft), recordVersion: career.version });
      made = draftRecord(record!, draft);
    }
    const shown = made && (await this.resumes.draftOf(made.career));
    return {
      state,
      error: row?.error ?? null,
      under: row?.findingAt ? stored : null,
      needsMatches: this.needsMatches(),
      updatedAt: row?.updatedAt.getTime() ?? null,
      draft,
      doc: shown?.doc ?? null,
      contact: shown?.rendered?.contact ?? null,
      hash: shown?.rendered?.hash ?? null,
      ids: made?.ids ?? {},
      ...places(general.doc, ctx),
    };
  }

  /** Everything before the run starts is synchronous, so two calls cannot both start one. */
  async find(): Promise<WordingView> {
    mustBeOn(this.handle);
    if (this.row()?.findingAt) throw new ConflictException(WORDING_REFUSED.finding);
    if (this.approving) throw new ConflictException('Your resume is being approved.');
    if (this.needsMatches()) throw new ConflictException('Needs skill checks on jobs first.');
    this.write({ findingAt: new Date(this.now()), error: null });
    const { signal } = (this.ac = new AbortController());
    void this.run(signal).catch(warnNotSaved(this.log, 'resume-wording-not-saved'));
    return this.get();
  }

  async stop(): Promise<WordingView> {
    mustBeOn(this.handle);
    const row = this.row();
    if (!row?.findingAt) throw new ConflictException(WORDING_REFUSED.notFinding);
    this.ac?.abort();
    this.end('stopped', row.draftJson ? 'Stopped.' : null);
    return this.get();
  }

  /** The person's whole state over the draft, checked again. Only the draft row is written. */
  async put(body: WordingPut): Promise<WordingView> {
    mustBeOn(this.handle);
    const general = await this.resumes.draftOf();
    // No await from here to the write.
    this.idle();
    const row = this.row();
    const draft = draftIn(row?.draftJson);
    if (row?.state !== 'ready' || !draft || !general.doc) throw itChanged();
    if (row.updatedAt.getTime() !== body.updatedAt) throw new ConflictException(WORDING_REFUSED.otherWindow);
    const ctx = buildContext(general.doc, recordOf(readCareer(this.handle)), storedMatches(this.handle).map((m) => m.match), skillNames(mySkills(this.handle, this.now())));
    const next = applyPut(draft, body, ctx, randomUUID);
    this.write({ draftJson: JSON.stringify(next), dismissedJson: JSON.stringify(dismissed247(keptOff(this.handle), draft, next)), updatedAt: new Date(this.now()), error: null });
    return this.get();
  }

  /** The draft into the record and its print into the approved copy, in one transaction, only as shown (I4). */
  async approve(shown: { updatedAt: number; hash: string }): Promise<WordingView> {
    mustBeOn(this.handle);
    this.idle();
    if (this.approving) throw new ConflictException('Your resume is being approved.');
    this.approving = true;
    try {
      const row = this.row();
      const draft = draftIn(row?.draftJson);
      if (row?.state !== 'ready' || !draft) throw itChanged();
      answered(draft);
      const { print } = await this.print(applied(recordOf(readCareer(this.handle)), draft).career);
      const written = this.profiles.effective('approve', () => this.commit(shown, print));
      this.resumes.adoptDraftPrint(written);
    } finally {
      this.approving = false;
    }
    return this.get();
  }

  /** Synchronous: nothing lands between what is compared and what is written. Returns the print that was stored. */
  private commit(shown: { updatedAt: number; hash: string }, waited: Draft['print']) {
    const career = stillRead(this.handle);
    const row = this.row()!;
    if (row.updatedAt.getTime() !== shown.updatedAt || career.version !== row.recordVersion) throw itChanged();
    const draft = draftIn(row.draftJson)!;
    const record = recordOf(career);
    const next = applied(record, draft).career;
    const d = this.resumes.current(next, waited);
    // The stored record's own document: `rebase` finds a line that changed under the same version (I5).
    const stored = this.resumes.current();
    // Only a ready print has a hash.
    if ('load' in d || d.view.hash !== shown.hash || 'load' in stored || !stored.doc || rebase(draft, buildContext(stored.doc, record, [], [])).removed) throw itChanged();
    const prior = this.db.select().from(resumes).where(isNull(resumes.jobId)).get();
    saveCareer(this.handle, next);
    this.resumes.approveRow(d);
    const { approvedPdf, ...before } = prior ?? {};
    const wrote = this.approvedAt();
    const slot = { career: career.careerJson, version: readCareer(this.handle).version, wrote, row: prior ? before : null };
    this.write({ state: 'approved', error: null, undoJson: JSON.stringify(slot), undoPdf: approvedPdf ?? null, updatedAt: new Date(this.now()) });
    return d.print;
  }

  /** The record and the approved copy as they were before Approve; the draft is ready again, as it was. */
  async undo(): Promise<WordingView> {
    mustBeOn(this.handle);
    this.idle();
    // The switch (I16) is `on()`'s, with no await since; the upload's text is `undoSlot`'s.
    this.profiles.effective('undo', () => {
      const career = readCareer(this.handle);
      const row = this.row();
      const slot = this.undoSlot(row, career);
      if (!slot) throw new ConflictException('Your record changed since; Undo is not possible.');
      putCareer(this.handle, { careerJson: slot.career, version: career.version + 1 });
      putBack(this.handle, isNull(resumes.jobId), slot.row, row!.undoPdf);
      this.write({ state: 'ready', error: null, undoJson: null, undoPdf: null, updatedAt: new Date(this.now()) });
    });
    return this.get();
  }

  /** The draft as shown. */
  async pdf(as: As = 'pdf'): Promise<{ name: string; bytes: Buffer }> {
    const { doc, draft } = await this.get();
    // Only a ready draft has a document.
    if (!doc || !draft) throw new ConflictException('There is no PDF to download.');
    answered(draft);
    const d = await this.print(applied(recordOf(readCareer(this.handle)), draft).career);
    return as === 'word' ? { name: wordName(d.view.generalName), bytes: await toWord(d.doc!, d.rendered!.contact) } : { name: d.view.generalName, bytes: d.pdf };
  }

  private async run(signal: AbortSignal): Promise<void> {
    const started = this.now();
    try {
      // Waited for: a print still under way has not passed its check.
      const general = await this.resumes.printed();
      if (general.view.state !== 'ready') throw new Error(general.view.reason ?? 'Your resume is being read.');
      signal.throwIfAborted();
      // One synchronous read of everything the proposal is made from.
      const career = readCareer(this.handle);
      const p = profileOf(this.handle);
      const apply = storedApply(p.applyJson);
      const matches = storedMatches(this.handle);
      const ctx = buildContext(general.doc!, recordOf(career), matches.map((m) => m.match), skillNames(mySkills(this.handle, this.now())));
      const found = findTerms({ text: plain(general.rendered!), matches, dismissed: keptOff(this.handle) });
      const input = promptInput([...ctx.lines.values()], found.worded, found.missing, found.kept, sourceText(p.resumeText!, 'resume', personOf(p)), apply.city ?? null);
      let reply: ResumeWordingCall = { changes: [], homes: [] };
      let costUsd: number | null = null;
      // With no line to reword and no term to place there is nothing to ask.
      if (input.groups.length || input.missing.length) {
        ({ output: reply, costUsd } = await askAi({
          models: this.models, pipeline: this.pipeline, task: 'resumeWording', prompt: prompts.resumeWording(input), schema: ResumeWordingCall, signal, ms: this.timeoutMs,
          refused: () => this.log.warn({ event: 'resume-wording-reply-refused' }),
        }));
      }
      // No await from here to the write: a stopped run writes nothing.
      if (signal.aborted) return;
      const draft = fromProposal(found, input.groups, reply, ctx, randomUUID);
      this.land(draft, career);
      this.log.log({ event: 'resume-wording-found', terms: draft.terms.length, changes: draft.changes.length, missing: draft.missing.length, ms: this.now() - started, costUsd });
    } catch (e) {
      if (signal.aborted) return;
      const { why, kind } = whyFailed(e);
      this.end('failed', `Could not make suggestions: ${why}.`);
      this.log.warn({ event: 'resume-wording-failed', kind, ms: this.now() - started });
    }
  }

  /** The new draft replaces the old one, unless the switch went off or the upload changed meanwhile, also when it was read again. */
  private land(draft: WordingDraft, from: CareerRow): void {
    this.db.transaction(() => {
      mayLand(this.handle, from);
      const at = new Date(this.now());
      this.write({ draftJson: JSON.stringify(draft), state: 'ready', recordVersion: from.version, findingAt: null, error: null, undoJson: null, undoPdf: null, madeAt: at, updatedAt: at });
    });
  }
}
