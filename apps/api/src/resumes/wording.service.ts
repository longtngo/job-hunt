import { Career, effectiveSkills, emptyCareer, errorMessage, openAsk, prompts, ResumeWordingCall, StoredMatch, WordingDraft, WORDING_REFUSED, type WordingPut, type WordingView } from '@jh/shared';
import { ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { eq, isNotNull, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { classify } from '../ai/classify';
import { badReply } from '../career/career.service';
import { EditRefused } from '../career/edit';
import type { Models } from '../ai/models';
import { AiTimeout, TIMEOUT_MS } from '../ai/tasks';
import { putCareer, readCareer, saveCareer, type CareerRow } from '../career/state';
import { sourceText } from '../career/text';
import type { DbHandle } from '../db/db';
import { foldsOf } from '../jobs/duplicates';
import { profile, resumeDrafts, resumes, skillMatches } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK } from '../jobs/jobs.service';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService, storedApply } from '../profile/profile.service';
import { bounded, failure } from '../skills/skills.service';
import { hashOf, readSettings } from '../skills/state';
import { storedArray, storedObject } from '../stored-json';
import { personOf, plain, ResumesService, type Draft } from './resumes.service';
import { buildContext } from './wording-check';
import { applyPut, dismissedOf, draftRecord, fromProposal, rebase } from './wording-draft';
import { findTerms, keyOf } from './wording-find';
import { promptInput } from './wording-lines';

/** A record the general resume was built from, so it parses. */
const recordOf = ({ careerJson }: CareerRow): Career => (careerJson === null ? emptyCareer() : Career.parse(storedObject(careerJson)));
const draftIn = (json: string | null | undefined) => WordingDraft.safeParse(storedObject(json)).data ?? null;
const itChanged = () => new ConflictException('It changed. Look again.');

/** What Approve replaced. `version` is the record's and `wrote` the approved row's time, both as Approve left them. */
type Slot = { career: string | null; version: number; wrote: number; row: Omit<typeof resumes.$inferSelect, 'approvedPdf'> | null };

/** A change whose line is gone cannot be applied. */
function applied(record: Career, draft: WordingDraft): Career {
  try {
    return draftRecord(record, draft).career;
  } catch (e) {
    throw e instanceof EditRefused ? itChanged() : e;
  }
}

function answered(draft: WordingDraft): void {
  const words = draft.changes.map(openAsk).find((w) => w);
  if (words) throw new ConflictException(`Answer the question about ${words[0]} first.`);
}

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

  private on(): void {
    if (!readCareer(this.handle).enabled) throw new NotFoundException('Optimized resumes is off.');
  }

  private profileRow() {
    return this.db.select().from(profile).where(eq(profile.id, 1)).get()!;
  }

  private matches(): { jobId: number; match: StoredMatch }[] {
    const folds = foldsOf(this.handle); // a folded copy is not a job
    return this.db.select({ jobId: skillMatches.jobId, json: skillMatches.replyJson }).from(skillMatches).where(isNotNull(skillMatches.replyJson)).all()
      .flatMap(({ jobId, json }) => {
        const match = folds.has(jobId) ? undefined : StoredMatch.safeParse(storedObject(json)).data;
        return match ? [{ jobId, match }] : [];
      });
  }

  private dismissed(): string[] {
    return (storedArray<unknown>(this.row()?.dismissedJson) ?? []).filter((t): t is string => typeof t === 'string');
  }

  /** No PUT, Approve or Undo under a Find. */
  private idle(): void {
    if (this.row()?.findingAt) throw new ConflictException(`${WORDING_REFUSED.finding} Stop to keep working on these.`);
  }

  /** Inside a transaction (I16): the switch still on, and the upload the one the record was read from. */
  private stillRead(): CareerRow {
    const career = readCareer(this.handle);
    if (!career.enabled || hashOf(this.profileRow().resumeText) !== career.resumeHash) throw itChanged();
    return career;
  }

  private approvedAt(): number | undefined {
    return this.db.select({ at: resumes.approvedAt }).from(resumes).where(isNull(resumes.jobId)).get()?.at.getTime();
  }

  /** The Undo slot, while the upload, the record and the approved row are still what Approve left. */
  private undoSlot(row: { undoJson: string | null } | undefined, career: CareerRow): Slot | null {
    const slot = storedObject<Slot>(row?.undoJson) as Slot | null | undefined;
    return slot && hashOf(this.profileRow().resumeText) === career.resumeHash && slot.version === career.version && slot.wrote === this.approvedAt() ? slot : null;
  }

  /** The print of the draft record, checked. */
  private async print(record: Career) {
    // The switch off meanwhile is told as a change (I16), not as a missing page.
    const d = await this.resumes.printed(record).catch((e: unknown) => {
      this.stillRead();
      throw e;
    });
    if (d.pdf) return { ...d, pdf: d.pdf };
    // An upload changed meanwhile is no failed check.
    this.stillRead();
    throw d.view.reason ? new ConflictException(`The printed resume did not pass its check: ${d.view.reason}`) : itChanged();
  }

  private needsMatches(): boolean {
    return !this.db.select({ id: skillMatches.jobId }).from(skillMatches).where(isNotNull(skillMatches.replyJson)).limit(1).get();
  }

  /** My skills, without the ones switched off. Edits that cannot be read give none: more words are then asked about. */
  private mine(): string[] {
    const { list, edits, window } = readSettings(this.handle);
    if (!edits) return [];
    return effectiveSkills(list ?? [], edits, { window, year: new Date(this.now()).getFullYear() }).filter((s) => s.state !== 'no').map((s) => s.name);
  }

  /** Off is a 404, from the general resume's own read. A ready draft is brought up to the record here, and saved unless a Find is
   * running. */
  async get(): Promise<WordingView> {
    const general = await this.resumes.draftOf();
    // No await from the row's read to the write: nothing lands between them.
    const row = this.row();
    const career = readCareer(this.handle);
    const state = row?.findingAt ? 'finding' : row?.state ?? 'none';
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
      under: row?.findingAt ? row.state : null,
      needsMatches: this.needsMatches(),
      updatedAt: row?.updatedAt.getTime() ?? null,
      draft,
      doc: shown?.doc ?? null,
      contact: shown?.rendered?.contact ?? null,
      hash: shown?.rendered?.hash ?? null,
      ids: made?.ids ?? {},
      jobs: (general.doc?.sections ?? []).flatMap((s) => s.blocks).flatMap((b) => (b.kind === 'job' ? [{ id: b.id, title: b.head.title, employer: b.head.employer }] : [])),
      lists: [...(ctx?.lines.values() ?? [])].filter((l) => l.kind === 'list').map(({ id, text }) => ({ id, label: text.includes(':') ? text.split(':')[0].trim() : 'your skills list' })),
    };
  }

  /** Everything before the run starts is synchronous, so two calls cannot both start one. */
  async find(): Promise<WordingView> {
    this.on();
    if (this.row()?.findingAt) throw new ConflictException(WORDING_REFUSED.finding);
    if (this.approving) throw new ConflictException('Your resume is being approved.');
    if (this.needsMatches()) throw new ConflictException('Needs skill checks on jobs first.');
    this.write({ findingAt: new Date(this.now()), error: null });
    const { signal } = (this.ac = new AbortController());
    void this.run(signal).catch((e: unknown) => this.log.error({ event: 'resume-wording-not-saved', kind: e instanceof Error ? e.name : typeof e }));
    return this.get();
  }

  async stop(): Promise<WordingView> {
    this.on();
    const row = this.row();
    if (!row?.findingAt) throw new ConflictException(WORDING_REFUSED.notFinding);
    this.ac?.abort();
    this.end('stopped', row.draftJson ? 'Stopped.' : null);
    return this.get();
  }

  /** The person's whole state over the draft, checked again. Only the draft row is written. */
  async put(body: WordingPut): Promise<WordingView> {
    this.on();
    const general = await this.resumes.draftOf();
    // No await from here to the write.
    this.idle();
    const row = this.row();
    const draft = draftIn(row?.draftJson);
    if (row?.state !== 'ready' || !draft || !general.doc) throw itChanged();
    if (row.updatedAt.getTime() !== body.updatedAt) throw new ConflictException(WORDING_REFUSED.otherWindow);
    const ctx = buildContext(general.doc, recordOf(readCareer(this.handle)), this.matches().map((m) => m.match), this.mine());
    const next = applyPut(draft, body, ctx, randomUUID);
    // A term kept off that this draft does not hold stays off. One it holds and does not keep off now is forgotten under every name
    // of its group: it may have been stored under an earlier main spelling.
    const off = dismissedOf(next);
    const back = new Set(draft.missing.filter((m) => !off.includes(m.key)).flatMap((m) => [m.key, ...m.spellings.map(keyOf)]));
    const dismissed = new Set([...this.dismissed().filter((t) => !back.has(t)), ...off]);
    this.write({ draftJson: JSON.stringify(next), dismissedJson: JSON.stringify([...dismissed]), updatedAt: new Date(this.now()), error: null });
    return this.get();
  }

  /** The draft into the record and its print into the approved copy, in one transaction, only as shown (I4). */
  async approve(shown: { updatedAt: number; hash: string }): Promise<WordingView> {
    this.on();
    this.idle();
    if (this.approving) throw new ConflictException('Your resume is being approved.');
    this.approving = true;
    try {
      const row = this.row();
      const draft = draftIn(row?.draftJson);
      if (row?.state !== 'ready' || !draft) throw itChanged();
      answered(draft);
      const { print } = await this.print(applied(recordOf(readCareer(this.handle)), draft));
      const written = this.profiles.effective('approve', () => this.commit(shown, print));
      this.resumes.adoptDraftPrint(written);
    } finally {
      this.approving = false;
    }
    return this.get();
  }

  /** Synchronous: nothing lands between what is compared and what is written. Returns the print that was stored. */
  private commit(shown: { updatedAt: number; hash: string }, waited: Draft['print']) {
    const career = this.stillRead();
    const row = this.row()!;
    if (row.updatedAt.getTime() !== shown.updatedAt || career.version !== row.recordVersion) throw itChanged();
    const draft = draftIn(row.draftJson)!;
    const record = recordOf(career);
    const next = applied(record, draft);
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
    this.on();
    this.idle();
    // The switch (I16) is `on()`'s, with no await since; the upload's text is `undoSlot`'s.
    this.profiles.effective('undo', () => {
      const career = readCareer(this.handle);
      const row = this.row();
      const slot = this.undoSlot(row, career);
      if (!slot) throw new ConflictException('Your record changed since; Undo is not possible.');
      putCareer(this.handle, { careerJson: slot.career, version: career.version + 1 });
      const general = isNull(resumes.jobId);
      if (slot.row) {
        const { approvedAt, updatedAt } = slot.row;
        this.db.update(resumes).set({ ...slot.row, approvedPdf: row!.undoPdf!, approvedAt: new Date(approvedAt), updatedAt: new Date(updatedAt) }).where(general).run();
      } else this.db.delete(resumes).where(general).run();
      this.write({ state: 'ready', error: null, undoJson: null, undoPdf: null, updatedAt: new Date(this.now()) });
    });
    return this.get();
  }

  /** The draft as shown. */
  async pdf(): Promise<{ name: string; bytes: Buffer }> {
    const { doc, draft } = await this.get();
    // Only a ready draft has a document.
    if (!doc || !draft) throw new ConflictException('There is no PDF to download.');
    answered(draft);
    const d = await this.print(applied(recordOf(readCareer(this.handle)), draft));
    return { name: d.view.generalName, bytes: d.pdf };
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
      const p = this.profileRow();
      const apply = storedApply(p.applyJson);
      const matches = this.matches();
      const ctx = buildContext(general.doc!, recordOf(career), matches.map((m) => m.match), this.mine());
      const found = findTerms({ text: plain(general.rendered!), matches, dismissed: this.dismissed() });
      const input = promptInput([...ctx.lines.values()], found.worded, found.missing, found.kept, sourceText(p.resumeText!, 'resume', personOf(p)), apply.city ?? null);
      let reply: ResumeWordingCall = { changes: [], homes: [] };
      let costUsd: number | null = null;
      // With no line to reword and no term to place there is nothing to ask.
      if (input.groups.length || input.missing.length) {
        const { aiPaused } = this.pipeline.state();
        if (aiPaused) throw new Error(errorMessage(aiPaused.kind, { message: aiPaused.message }));
        ({ output: reply, costUsd } = await this.ask(prompts.resumeWording(input), signal));
      }
      // No await from here to the write: a stopped run writes nothing.
      if (signal.aborted) return;
      const draft = fromProposal(found, input.groups, reply, ctx, randomUUID);
      this.land(draft, career);
      this.log.log({ event: 'resume-wording-found', terms: draft.terms.length, changes: draft.changes.length, missing: draft.missing.length, ms: this.now() - started, costUsd });
    } catch (e) {
      if (signal.aborted) return;
      // The SDK's words for a reply that is not the asked shape mean nothing to the person.
      const why = badReply(e) ? 'the AI reply could not be read' : failure(e).error.replace(/\.+$/, '');
      this.end('failed', `Could not make suggestions: ${why}.`);
      this.log.warn({ event: 'resume-wording-failed', kind: badReply(e) ? 'bad_reply' : classify(e), ms: this.now() - started });
    }
  }

  /** A reply of the wrong shape is asked for once more; the time limit is for both tries together. */
  private async ask(prompt: string, signal: AbortSignal) {
    const until = Date.now() + this.timeoutMs;
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      try {
        return await bounded(this.models, 'resumeWording', prompt, ResumeWordingCall, signal, Math.max(0, until - Date.now()));
      } catch (e) {
        if (e instanceof AiTimeout) throw new AiTimeout(this.timeoutMs);
        if (!badReply(e) || attempt === 2) throw e;
        this.log.warn({ event: 'resume-wording-reply-refused' });
      }
    }
  }

  /** The new draft replaces the old one, unless the switch went off or the upload changed meanwhile, also when it was read again. */
  private land(draft: WordingDraft, from: CareerRow): void {
    this.db.transaction(() => {
      const career = readCareer(this.handle);
      if (!career.enabled) throw new Error('Optimized resumes is off.');
      if (hashOf(this.profileRow().resumeText) !== career.resumeHash || career.resumeHash !== from.resumeHash) throw new Error('Your resume changed.');
      const at = new Date(this.now());
      this.write({ draftJson: JSON.stringify(draft), state: 'ready', recordVersion: from.version, findingAt: null, error: null, undoJson: null, undoPdf: null, madeAt: at, updatedAt: at });
    });
  }
}
