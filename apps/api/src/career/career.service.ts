import { BadRequestException, ConflictException, Inject, Injectable, InternalServerErrorException, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  Career, CareerCompareCall, CareerReadCall, emptyCareer, errorMessage, prompts, SOURCES, type CareerEdit, type CareerPatch, type CareerView,
} from '@jh/shared';
import { NoObjectGeneratedError, NoOutputGeneratedError } from 'ai';
import { eq } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { AI_PAUSE, classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { TIMEOUT_MS } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { profile } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK } from '../jobs/jobs.service';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService, storedApply } from '../profile/profile.service';
import { bounded, failure } from '../skills/skills.service';
import { type About, hashOf, resumeKeyOf, uploadedAbout } from '../skills/state';
import { storedObject } from '../stored-json';
import { applyEdit, EditRefused } from './edit';
import { comparison, merge, removeLinkedin } from './merge';
import { putCareer, readCareer, type CareerRow } from './state';
import { ReplyRefused, sourceText, toExtract, type Kind } from './text';
import { view } from './view';

const NOT_READ: Record<Kind, string> = { resume: 'Your resume could not be read.', linkedin: 'LinkedIn could not be read.' };

/** The stored record does not parse. Its message is all that is said: the content is private. */
class Unreadable extends Error {
  constructor() {
    super('The stored career record cannot be read.');
  }
}
/** The AI account is paused: the message is the app's own text for that. */
class Paused extends Error {}

/** A reply that is asked for once more: it did not fit the text, or it is not the asked shape. */
const badReply = (e: unknown) => e instanceof ReplyRefused || NoObjectGeneratedError.isInstance(e) || NoOutputGeneratedError.isInstance(e);

/** Reads the resume and LinkedIn into the career record: one run at a time, each source saved on its own, so a failure keeps
 * what was read before it. Everything it says in a log is a count, a time, a cost or an error's kind. */
@Injectable()
export class CareerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('career');
  /** The live run's stop; set until the run has returned. */
  private ac?: AbortController;
  /** A trigger came while a run was live: it alone starts the next one. */
  private again = false;
  private poked = false;
  private closed = false;
  timeoutMs = TIMEOUT_MS.careerRead;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(PipelineService) private readonly pipeline: PipelineService,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    @Inject(ProfileService) private readonly profiles: ProfileService,
  ) {}

  private get db() {
    return this.handle.db;
  }

  onModuleInit(): void {
    this.profiles.onTextChanged(() => this.poke());
    if (readCareer(this.handle).state === 'running') this.wake(); // the process stopped while reading
  }

  /** The row stays `running`: the next boot goes on. */
  onModuleDestroy(): void {
    this.closed = true;
    this.ac?.abort();
  }

  on(): boolean {
    return readCareer(this.handle).enabled;
  }

  /** The extra pages kept in this row, by page. */
  pages(): Record<string, string> {
    return (storedObject(readCareer(this.handle).pagesJson) ?? {}) as Record<string, string>;
  }

  /** A finished LinkedIn read's two extra pages: kept in this row only. */
  linkedinRead(pages: Record<string, string>): void {
    putCareer(this.handle, { pagesJson: JSON.stringify(pages) });
    this.poke(); // the pages may be all that changed
  }

  /** One wake for all that happens at once, after the caller's write: two would read a failed source a second time. */
  private poke(): void {
    if (this.poked) return;
    this.poked = true;
    queueMicrotask(() => {
      this.poked = false;
      this.wake();
    });
  }

  /** The texts as they are read: LinkedIn's with the extra pages. */
  private texts(): About {
    const { resumeText, linkedinText } = uploadedAbout(this.handle);
    const pages = Object.values(this.pages());
    return { resumeText, linkedinText: linkedinText?.trim() ? [linkedinText, ...pages].join('\n\n') : null };
  }

  /** The sources whose present text is not in the record. */
  private unread(row: CareerRow, texts: About): Kind[] {
    return SOURCES.filter((k) => {
      const hash = hashOf(texts[`${k}Text`]);
      return hash !== null && hash !== row[`${k}Hash`];
    });
  }

  /** There is something to read, or a removed LinkedIn to take out. */
  private work(row: CareerRow, texts: About): boolean {
    return this.unread(row, texts).length > 0 || (texts.linkedinText === null && row.linkedinHash !== null);
  }

  /** Starts a run if one is to be made: the switch on, something to do, and these texts not stopped. */
  private wake(): void {
    if (this.closed) return;
    const row = readCareer(this.handle);
    if (!row.enabled) return;
    if (this.ac) {
      this.again = true;
      return;
    }
    const texts = this.texts();
    if (!this.work(row, texts) || (row.heldKey !== null && row.heldKey === resumeKeyOf(texts))) {
      if (row.state === 'running' || row.state === 'failed') putCareer(this.handle, { state: 'done', error: null });
      return;
    }
    putCareer(this.handle, { state: 'running', error: null, heldKey: null });
    const ac = (this.ac = new AbortController());
    void this.run(ac.signal).finally(() => {
      this.ac = undefined;
      if (!this.again) return;
      this.again = false;
      this.wake();
    });
  }

  setOn(on: boolean): CareerView {
    if (on !== this.on()) {
      if (on) {
        this.profiles.effective('switch', () => putCareer(this.handle, { enabled: true, heldKey: null }));
        this.wake();
      } else {
        this.profiles.effective('switch', () => putCareer(this.handle, { enabled: false, ...(readCareer(this.handle).state === 'running' && { state: 'none' as const }) }));
        this.ac?.abort();
      }
    }
    return this.view();
  }

  /** Read again and Try again: what is not in the record yet; when all of it is, both sources once more. */
  read(): CareerView {
    const row = readCareer(this.handle);
    if (!row.enabled) throw new ConflictException('Optimized resumes is off.');
    if (row.state === 'running') throw new ConflictException('Your resume is already being read.');
    const texts = this.texts();
    if (resumeKeyOf(texts) === null) throw new ConflictException('There is no resume or LinkedIn to read.');
    putCareer(this.handle, { state: 'running', error: null, heldKey: null, ...(!this.work(row, texts) && { resumeHash: row.resumeHash && '', linkedinHash: row.linkedinHash && '' }) });
    this.wake();
    return this.view();
  }

  stop(): CareerView {
    if (readCareer(this.handle).state !== 'running') throw new ConflictException('Nothing is being read.');
    putCareer(this.handle, { state: 'stopped', error: null, heldKey: resumeKeyOf(this.texts()) });
    this.ac?.abort();
    return this.view();
  }

  private record(): Career {
    const stored = readCareer(this.handle).careerJson;
    if (stored === null) return emptyCareer();
    const parsed = Career.safeParse(storedObject(stored));
    if (!parsed.success) throw new Unreadable();
    return parsed.data;
  }

  /** The record and what goes with it, in the caller's transaction. */
  private save(c: Career, set: Parameters<typeof putCareer>[1] = {}): void {
    const row = readCareer(this.handle);
    const json = JSON.stringify(c);
    const changed = !isDeepStrictEqual(JSON.parse(json), storedObject(row.careerJson));
    const all = { ...set, ...(changed && { careerJson: json, version: row.version + 1 }) };
    if (Object.keys(all).length) putCareer(this.handle, all);
  }

  /** `signal` alone says that this run was stopped: once it is, nothing is written. */
  private async run(signal: AbortSignal): Promise<void> {
    const started = this.now();
    let source: Kind | undefined;
    let end: { state: 'done' | 'failed'; error: string | null } = { state: 'done', error: null };
    try {
      if (this.texts().linkedinText === null && readCareer(this.handle).linkedinHash !== null) {
        this.db.transaction(() => this.save(removeLinkedin(this.record()), { linkedinHash: null, linkedinReadAt: null }));
      }
      for (const kind of SOURCES) {
        source = kind;
        const text = this.texts()[`${kind}Text`];
        const hash = hashOf(text);
        if (hash === null || hash === readCareer(this.handle)[`${kind}Hash`]) continue;
        this.again = false; // this read has what came before it
        const snapshot = this.record();
        const sent = sourceText(text!, kind, this.person());
        const extract = await this.ask('careerRead', prompts.careerRead(kind, sent.sent), CareerReadCall, signal, (reply) => toExtract(reply, sent));
        const asked = comparison(snapshot, kind, extract);
        // The record holds the source's own words: they are cut like the lines of a read before they are sent.
        const masked: typeof asked = asked && JSON.parse(JSON.stringify(asked), (_, v) => (typeof v === 'string' ? sent.mask(v) : v));
        const reply = masked && await this.ask('careerCompare', prompts.careerCompare(masked.old, masked.new), CareerCompareCall, signal, (r) => r);
        signal.throwIfAborted();
        const saved = this.db.transaction(() => {
          if (hashOf(this.texts()[`${kind}Text`]) !== hash) return false;
          const c = merge(this.record(), kind, extract, reply, this.now());
          this.save(c, { [`${kind}Hash`]: hash, [`${kind}ReadAt`]: new Date(this.now()) });
          return true;
        });
        this.log.log({ event: 'career-source-read', source: kind, saved, jobs: extract.jobs.length });
        // A text that changed meanwhile is read again, the resume first.
        if (!saved) {
          this.again = true;
          break;
        }
      }
    } catch (e) {
      if (signal.aborted) return;
      const kind = classify(e);
      const error = e instanceof Unreadable || e instanceof Paused ? e.message : AI_PAUSE.includes(kind) ? failure(e).error : NOT_READ[source ?? 'resume'];
      end = { state: 'failed', error };
      this.log.warn({ event: 'career-run-failed', source, kind, ...(e instanceof ReplyRefused && { why: e.message }) });
    }
    try {
      putCareer(this.handle, end);
      this.log.log({ event: 'career-run-ended', state: end.state, ms: this.now() - started });
    } catch (e) {
      this.log.error({ event: 'career-run-not-saved', kind: e instanceof Error ? e.name : typeof e });
    }
  }

  /** The contact values the app knows, none of which is sent. */
  private person() {
    const row = this.db.select({ applyJson: profile.applyJson, linkedinName: profile.linkedinName }).from(profile).where(eq(profile.id, 1)).get()!;
    return { ...storedApply(row.applyJson), linkedinName: row.linkedinName };
  }

  private async ask<S extends z.ZodType, T>(task: 'careerRead' | 'careerCompare', prompt: string, schema: S, signal: AbortSignal, take: (reply: z.infer<S>) => T): Promise<T> {
    for (let attempt = 1; ; ) {
      signal.throwIfAborted();
      const { aiPaused } = this.pipeline.state();
      if (aiPaused) throw new Paused(errorMessage(aiPaused.kind, { message: aiPaused.message }));
      const epoch = this.pipeline.authEpoch;
      const started = this.now();
      try {
        const res = await bounded(this.models, task, prompt, schema, signal, this.timeoutMs);
        this.log.log({ event: 'career-call-done', task, ms: this.now() - started, costUsd: res.costUsd });
        return take(res.output);
      } catch (e) {
        // A login a sign-in has since replaced: the call is made again, as the pipeline does.
        if (classify(e) === 'ai_auth' && epoch < this.pipeline.authEpoch) continue;
        if (!badReply(e) || attempt++ === 2) throw e;
        this.log.warn({ event: 'career-reply-refused', task });
      }
    }
  }

  view(): CareerView {
    const row = readCareer(this.handle);
    const texts = this.texts();
    const resumeAt = texts.resumeText?.trim() ? this.profiles.get().resumeImportedAt ?? row.resumeReadAt?.getTime() ?? null : null;
    const linkedinAt = texts.linkedinText ? this.profiles.linkedin().profile?.addedAt ?? row.linkedinReadAt?.getTime() ?? null : null;
    let shown: ReturnType<typeof view> = { questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 };
    let broken: string | null = null;
    try {
      shown = view(this.record(), { resumeAt, linkedinAt, resumeText: texts.resumeText });
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      broken = e.message;
    }
    return {
      on: row.enabled,
      state: broken ? 'failed' : row.state,
      error: broken ?? row.error,
      reading: this.unread(row, texts),
      resume: texts.resumeText?.trim() ? { at: resumeAt } : null,
      linkedin: texts.linkedinText ? { at: linkedinAt, older: linkedinAt !== null && resumeAt !== null && linkedinAt < resumeAt } : null,
      ...shown,
    };
  }

  edit(edit: CareerEdit): { view: CareerView; undo: CareerPatch[]; undone?: number } {
    let done: ReturnType<typeof applyEdit>;
    try {
      done = this.db.transaction(() => {
        const out = applyEdit(this.record(), edit, this.now());
        this.save(out.career);
        return out;
      });
    } catch (e) {
      if (e instanceof Unreadable) throw new InternalServerErrorException(e.message);
      if (e instanceof EditRefused) throw e.gone ? new ConflictException(e.message) : new BadRequestException(e.message);
      // An Undo comes from the browser: one that leaves no valid record is refused, with no word of its content.
      if (edit.op === 'undo') throw new BadRequestException('That cannot be undone.');
      throw e;
    }
    return { view: this.view(), undo: done.undo, ...(done.undone !== undefined && { undone: done.undone }) };
  }
}
