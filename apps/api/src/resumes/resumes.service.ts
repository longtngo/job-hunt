import { Career, emptyCareer, type Gap, type GeneralView, type ResumeDoc, type Run } from '@jh/shared';
import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { eq, isNull } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { readCareer, type CareerRow } from '../career/state';
import { sourceText, type Person } from '../career/text';
import type { DbHandle } from '../db/db';
import { profile, resumes } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK } from '../jobs/jobs.service';
import { PROFILE_HOME, ProfileService, storedApply } from '../profile/profile.service';
import { hashOf } from '../skills/state';
import { storedObject } from '../stored-json';
import { checkPdf, type Check } from './check';
import { approved as approvedCopy, generalName, uploadName } from './current';
import { buildDocument } from './document';
import { readEmphasis } from './emphasis';
import { plain } from './kept';
import { PrintFailed, printPdf, render, type Rendered } from './print';
import { toWord, wordName } from './word';

export const PRINTER = Symbol('PRINTER');
export type Printer = (r: Rendered) => Promise<{ pdf: Buffer; check: Check }>;
export const printAndCheck: Printer = async (r) => {
  const pdf = await printPdf(r.html);
  return { pdf, check: await checkPdf(pdf, r) };
};

/** One print: in flight until `result` is set. */
type Print = { hash: string; done: Promise<void>; result?: { pdf: Buffer; check: Check } | { error: unknown } };
/** One read of the upload's bold and italics: in flight until `runs` is set. */
type Emphasis = { key: string; done: Promise<void>; runs?: Run[][] | null };
/** What the page shows, and what it was made from. `pdf`: the checked print, only when ready. `failed`: the view reports a print that
 * is not to be kept. */
export type Draft = { view: GeneralView; print?: Print; doc?: ResumeDoc; rendered?: Rendered; pdf?: Buffer; failed?: boolean };

const NOT_RIGHT = 'The PDF did not come out right.';

/** A change to a built document that can leave lines out. */
export type Shape = (doc: ResumeDoc) => { doc: ResumeDoc; gaps: Gap[] };
/** Why no document can be built: the page's state, words and button. */
type No = { state: 'not-read' | 'reading' | 'unmatched'; reason: string | null; action: 'career' | null };
type Built = { doc: ResumeDoc; rendered: Rendered; gaps: Gap[] };
export type JobDoc = Built | { cannot: Pick<No, 'reason' | 'action'> };
/** What a download is: the PDF, or the same words as a Word file (backlog 251). */
export type As = 'pdf' | 'word';

/** Who the resume is about, for what `sourceText` hides. */
export const personOf = (p: typeof profile.$inferSelect): Person => {
  const { fullName, email, phone, website, linkedin } = storedApply(p.applyJson);
  return { fullName, linkedinName: p.linkedinName, email, phone, website, linkedin };
};

@Injectable()
export class ResumesService {
  private readonly log = new Logger('resumes');
  /** The cache and the single flight, by the hash of what is printed. One slot for the stored record and one for a given (draft)
   * record: both are polled while they print, so one slot would let them evict each other.
   * The draft slot serves one draft at a time; with drafts per job (248) it needs a key. */
  private prints: { stored?: Print; draft?: Print } = {};
  // ponytail: kept by the text's hash, so another file with the same words keeps the first one's bold and italics until a restart.
  // Upgrade: add the file's hash to the key.
  private emphasis?: Emphasis;
  /** `printOf`'s prints under way, by hash. */
  private readonly printing = new Map<string, Promise<{ pdf: Buffer; pages: number }>>();

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly profiles: ProfileService,
    @Inject(PRINTER) private readonly printer: Printer,
    @Inject(PROFILE_HOME) private readonly home: string,
    @Inject(CLOCK) private readonly now: () => number,
  ) {}

  async general(): Promise<GeneralView> {
    // A failed emphasis read is not kept: this read of the page tries again.
    if (this.emphasis?.runs === null) this.emphasis = undefined;
    const d = await this.draftOf();
    // A failure is told once; the next read prints again.
    if (d.failed) this.prints.stored = undefined;
    return d.view;
  }

  /** The reading view of the draft that is ready now. */
  async view(hash: string): Promise<{ html: string }> {
    // Only the kept print can be it: asking for any other starts no print. Off is a 404 too.
    const d = this.prints.stored?.hash === hash ? await this.draftOf() : undefined;
    // `view.hash` is set only when ready.
    if (d?.view.hash !== hash) throw new NotFoundException('That view is gone.');
    return { html: d!.rendered!.html };
  }

  /** Stores the ready draft the caller was shown, and nothing else. A print still under way is waited for. */
  async approve(hash: string): Promise<GeneralView> {
    // No await between the last `current()` and the write: what was compared is what is stored.
    for (;;) {
      const d = this.current();
      if ('load' in d) await d.load();
      else if (d.print?.hash === hash && !d.print.result) await d.print.done;
      else {
        // `view.hash` is set only when ready, which takes a passed check.
        if (d.view.hash !== hash) throw new ConflictException('It changed, look again.');
        this.profiles.effective('approve', () => this.approveRow(d));
        this.log.log({ event: 'resume-approved', hash8: hash.slice(0, 8), pages: d.view.check!.pages });
        return this.general();
      }
    }
  }

  /** Writes a ready draft as the general row. The caller has compared it with what was shown, with no await since, and runs this
   * inside `effective`. */
  approveRow(d: Draft): void {
    const at = new Date(this.now());
    const row = { approvedJson: JSON.stringify(d.doc), approvedText: plain(d.rendered!), approvedPdf: d.pdf!, approvedHash: d.view.hash!, approvedAt: at, updatedAt: at };
    if (!this.handle.db.update(resumes).set(row).where(isNull(resumes.jobId)).run().changes) this.handle.db.insert(resumes).values({ ...row, jobId: null }).run();
  }

  /** Once an approved draft is the stored record, its print is the stored one's: nothing is printed again. */
  adoptDraftPrint(print: Draft['print']): void {
    this.prints.stored = print;
  }

  /** `draftOf`, with the print finished. */
  printed(record?: Career): Promise<Draft> {
    return this.draftOf(record, true);
  }

  /** The approved copy while it is what the page shows, or while there is no other; else the ready draft. */
  async pdf(as: As = 'pdf'): Promise<{ name: string; bytes: Buffer }> {
    const { view, pdf, doc, rendered } = await this.draftOf();
    const bytes = view.approvedAt && !view.changed && !view.looks ? approvedCopy(this.handle, { pdf: resumes.approvedPdf })!.pdf : pdf;
    if (!bytes) throw new ConflictException('There is no PDF to download.');
    // Where the approved copy's PDF is given, the page's words are its words.
    return as === 'word' ? { name: wordName(view.generalName), bytes: await toWord(doc!, rendered!.contact) } : { name: view.generalName, bytes };
  }

  /** The general resume, or the draft of a given record; without `wait` its print may still be under way. */
  async draftOf(record?: Career, wait = false): Promise<Draft> {
    let waited: Print | undefined;
    for (;;) {
      const d = this.current(record, waited);
      if ('load' in d) await d.load();
      else if (wait && d.print && !d.print.result) await (waited = d.print).done;
      else {
        // A failed draft print is kept, so a poll starts no other: only a caller that waits for it takes it, and is told once.
        // The stored one's stays for the page: only `general` takes it.
        if (wait && d.failed && this.prints.draft === d.print) this.prints.draft = undefined;
        return d;
      }
    }
  }

  /** Synchronous, so what it says still holds for the caller's next statement. `load` when the upload's emphasis is not read yet.
   * A given record is printed in place of the stored one, on the draft slot. `waited` is a print the caller waited for: it is used even
   * if its slot has since moved on, so two callers with different records cannot restart each other's print for ever. */
  current(record?: Career, waited?: Print): Draft | { load: () => Promise<void> } {
    const career = readCareer(this.handle);
    if (!career.enabled) throw new NotFoundException('Optimized resumes is off.');
    const p = this.handle.db.select().from(profile).where(eq(profile.id, 1)).get()!;
    const apply = storedApply(p.applyJson);
    const approved = approvedCopy(this.handle, { approvedText: resumes.approvedText, approvedAt: resumes.approvedAt, approvedHash: resumes.approvedHash });
    const view = (state: GeneralView['state'], more: Partial<GeneralView> = {}, text?: string): GeneralView => {
      const changed = !!approved && text !== approved.approvedText;
      return {
        state, reason: null, action: null, check: null, hash: null,
        approvedAt: approved?.approvedAt.toISOString() ?? null,
        changed,
        // Only a ready print has a hash.
        looks: !!approved && !changed && !!more.hash && more.hash !== approved.approvedHash,
        uploadedName: uploadName(p),
        generalName: generalName(apply.fullName),
        career: career.state,
        ...more,
      };
    };
    const built = this.docNow(record);
    if ('load' in built) return built;
    if ('state' in built) return { view: view(built.state, { reason: built.reason, action: built.action }) };
    const { rendered } = built;
    const slot = record ? 'draft' : 'stored';
    const print = [waited, this.prints[slot]].find((x) => x?.hash === rendered.hash) ?? this.start(rendered, slot);
    const made = { print, doc: built.doc, rendered };
    const shown = (state: GeneralView['state'], more?: Partial<GeneralView>) => ({ ...made, view: view(state, more, plain(rendered)) });

    const { result } = print;
    if (!result) return shown('printing');
    if (!('error' in result) && result.check.ok) return { ...shown('ready', { hash: print.hash, check: { pages: result.check.pages } }), pdf: result.pdf };
    const no = this.failure(result, rendered, record);
    return { ...shown(no.state, { reason: no.reason, action: no.action }), failed: true };
  }

  /** What `current` does up to the print, from the same stored rows. */
  docNow(record?: Career, shape?: Shape): Built | No | { load: () => Promise<void> } {
    const career = readCareer(this.handle);
    const p = this.handle.db.select().from(profile).where(eq(profile.id, 1)).get()!;
    const apply = storedApply(p.applyJson);
    const notRead: No = { state: 'not-read', reason: 'My career has not read your resume yet.', action: 'career' };

    const textHash = hashOf(p.resumeText);
    if (textHash === null) return notRead;
    if (textHash !== career.resumeHash) return career.state === 'running' ? { state: 'reading', reason: null, action: null } : notRead;
    const shownRecord = record ?? this.record(career);
    if (!shownRecord) return notRead;

    const person = personOf(p);
    const upload = uploadName(p);
    const file = extname(upload ?? '').toLowerCase() === '.pdf' ? upload : null;
    let read: Emphasis | undefined;
    if (file) {
      read = this.emphasis?.key === textHash ? this.emphasis : (this.emphasis = this.readUpload(file, textHash, p.resumeText!, person));
      const { done } = read;
      if (read.runs === undefined) return { load: () => done };
    }

    const built = buildDocument({ text: p.resumeText!, career: shownRecord, emphasis: read?.runs ?? null, person, city: apply.city ?? null });
    if ('refused' in built) {
      const { line, text } = built.refused;
      const reason = line === null ? `This line from My career has no place in your file: “${text}”` : `This line of your file has no place: “${text}”`;
      return { state: 'unmatched', reason, action: 'career' };
    }
    const { doc, gaps } = shape ? shape(built.doc) : { doc: built.doc, gaps: [] };
    const rendered = render(doc, { fullName: apply.fullName ?? null, city: apply.city ?? null, phone: apply.phone ?? null, email: apply.email ?? null });
    return { doc, rendered, gaps };
  }

  /** `docNow` once the upload's emphasis is read. Nothing is printed. */
  async jobDoc(): Promise<JobDoc> {
    for (;;) {
      const d = this.docNow();
      if ('load' in d) await d.load();
      else return 'state' in d ? { cannot: { reason: d.reason, action: d.action } } : d;
    }
  }

  /** The checked print of one document, shared only while it is under way. A print that fails its check is a 409. */
  printOf(rendered: Rendered, record?: Career): Promise<{ pdf: Buffer; pages: number }> {
    let under = this.printing.get(rendered.hash);
    if (!under) {
      under = this.print(rendered).then((result) => {
        if (!('error' in result) && result.check.ok) return { pdf: result.pdf, pages: result.check.pages };
        throw new ConflictException(`The printed resume did not pass its check: ${this.failure(result, rendered, record).reason}`);
      });
      under = under.finally(() => this.printing.delete(rendered.hash));
      this.printing.set(rendered.hash, under);
    }
    return under;
  }

  /** What a print that may not be kept says. */
  private failure(result: NonNullable<Print['result']>, rendered: Rendered, record?: Career): { state: GeneralView['state']; reason: string; action: GeneralView['action'] } {
    const failed = (state: GeneralView['state'], reason: string, action: GeneralView['action']) => ({ state, reason, action });
    if ('error' in result) {
      return result.error instanceof PrintFailed && result.error.stage === 'launch'
        ? failed('chrome-failed', "Can't make the PDF: Chrome did not start.", 'again')
        : failed('check-failed', NOT_RIGHT, 'again');
    }
    const { check } = result;
    // Only a character and its line can be worded; anything else is a print that went wrong.
    if (check.ok || check.char === undefined || check.line === undefined) return failed('check-failed', NOT_RIGHT, 'again');
    const no = `The resume font has no “${check.char}”.`;
    const { text } = rendered.lines[check.line];
    // A character only the draft holds came with a suggestion: My career has no such line to change.
    const suggested = !!record && JSON.stringify(record).includes(check.char) && !(readCareer(this.handle).careerJson ?? '').includes(check.char);
    // Contact is printed from the application details, not from My career.
    return check.where === 'contact'
      ? failed('check-failed', `${no} Change it in Application answers: “${text}”`, 'profile')
      : failed('check-failed', `${no} Change this ${suggested ? 'suggestion' : 'line in My career'}: “${text}”`, 'career');
  }

  /** Null for a stored record that does not parse. */
  private record({ careerJson }: CareerRow): Career | null {
    if (careerJson === null) return emptyCareer();
    return Career.safeParse(storedObject(careerJson)).data ?? null;
  }

  /** A file that cannot be read gives a resume with no bold or italics. */
  private readUpload(file: string, key: string, text: string, person: Person): Emphasis {
    const read = { key } as Emphasis;
    const runs = async () => readEmphasis(readFileSync(join(this.home, 'resume', file)), sourceText(text, 'resume', person).own);
    read.done = runs().then(
      (found) => void (read.runs = found),
      (e: unknown) => {
        this.log.warn({ event: 'resume-emphasis-failed', error: e instanceof Error ? e.name : typeof e });
        read.runs = null;
      },
    );
    return read;
  }

  private start(rendered: Rendered, slot: 'stored' | 'draft'): Print {
    const print = { hash: rendered.hash } as Print;
    print.done = this.print(rendered).then((result) => void (print.result = result));
    return (this.prints[slot] = print);
  }

  /** Never rejects: a failed print is a result too. */
  private print(rendered: Rendered): Promise<NonNullable<Print['result']>> {
    return this.printer(rendered).catch((error: unknown) => {
      // The print logs its own; the name only, as a message can quote the page.
      if (!(error instanceof PrintFailed)) this.log.warn({ event: 'resume-print', stage: 'check', error: error instanceof Error ? error.name : typeof error });
      return { error };
    });
  }
}
