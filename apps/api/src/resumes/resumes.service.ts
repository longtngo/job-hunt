import { Career, emptyCareer, type GeneralView, type ResumeDoc, type Run } from '@jh/shared';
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
import { PrintFailed, printPdf, render, type Rendered } from './print';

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
type Draft = { view: GeneralView; print?: Print; doc?: ResumeDoc; rendered?: Rendered; pdf?: Buffer; failed?: boolean };

const NOT_RIGHT = 'The PDF did not come out right.';
/** The stored text of a resume, which every AI consumer reads: one printed line per line. `Rendered.text` is the check's. */
const plain = (r: Rendered) => r.lines.map((l) => l.text).join('\n');

@Injectable()
export class ResumesService {
  private readonly log = new Logger('resumes');
  /** The one print kept: the cache and the single flight, by the hash of what is printed. */
  private print?: Print;
  // ponytail: kept by the text's hash, so another file with the same words keeps the first one's bold and italics until a restart.
  // Upgrade: add the file's hash to the key.
  private emphasis?: Emphasis;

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
    const d = await this.draft();
    // A failure is told once; the next read prints again.
    if (d.failed) this.print = undefined;
    return d.view;
  }

  /** The reading view of the draft that is ready now. */
  async view(hash: string): Promise<{ html: string }> {
    // Only the kept print can be it: asking for any other starts no print. Off is a 404 too.
    const d = this.print?.hash === hash ? await this.draft() : undefined;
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
        const at = new Date(this.now());
        const row = { approvedJson: JSON.stringify(d.doc), approvedText: plain(d.rendered!), approvedPdf: d.pdf!, approvedHash: hash, approvedAt: at, updatedAt: at };
        this.profiles.effective('approve', () => {
          if (!this.handle.db.update(resumes).set(row).where(isNull(resumes.jobId)).run().changes) this.handle.db.insert(resumes).values({ ...row, jobId: null }).run();
        });
        this.log.log({ event: 'resume-approved', hash8: hash.slice(0, 8), pages: d.view.check!.pages });
        return this.general();
      }
    }
  }

  /** The approved copy while it is what the page shows, or while there is no other; else the ready draft. */
  async pdf(): Promise<{ name: string; bytes: Buffer }> {
    const { view, pdf } = await this.draft();
    const bytes = view.approvedAt && !view.changed && !view.looks ? approvedCopy(this.handle, { pdf: resumes.approvedPdf })!.pdf : pdf;
    if (!bytes) throw new ConflictException('There is no PDF to download.');
    return { name: view.generalName, bytes };
  }

  private async draft(): Promise<Draft> {
    for (;;) {
      const d = this.current();
      if ('view' in d) return d;
      await d.load();
    }
  }

  /** Synchronous, so what it says still holds for the caller's next statement. `load` when the upload's emphasis is not read yet. */
  private current(): Draft | { load: () => Promise<void> } {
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
    const notRead = { view: view('not-read', { reason: 'My career has not read your resume yet.', action: 'career' }) };

    const textHash = hashOf(p.resumeText);
    if (textHash === null) return notRead;
    if (textHash !== career.resumeHash) return career.state === 'running' ? { view: view('reading') } : notRead;
    const record = this.record(career);
    if (!record) return notRead;

    const person: Person = { fullName: apply.fullName, linkedinName: p.linkedinName, email: apply.email, phone: apply.phone, website: apply.website, linkedin: apply.linkedin };
    const upload = uploadName(p);
    const file = extname(upload ?? '').toLowerCase() === '.pdf' ? upload : null;
    let read: Emphasis | undefined;
    if (file) {
      read = this.emphasis?.key === textHash ? this.emphasis : (this.emphasis = this.readUpload(file, textHash, p.resumeText!, person));
      const { done } = read;
      if (read.runs === undefined) return { load: () => done };
    }

    const built = buildDocument({ text: p.resumeText!, career: record, emphasis: read?.runs ?? null, person, city: apply.city ?? null });
    if ('refused' in built) {
      const { line, text } = built.refused;
      const reason = line === null ? `This line from My career has no place in your file: “${text}”` : `This line of your file has no place: “${text}”`;
      return { view: view('unmatched', { reason, action: 'career' }) };
    }
    const rendered = render(built.doc, { fullName: apply.fullName ?? null, city: apply.city ?? null, phone: apply.phone ?? null, email: apply.email ?? null });
    const print = this.print?.hash === rendered.hash ? this.print : this.start(rendered);
    const made = { print, doc: built.doc, rendered };
    const shown = (state: GeneralView['state'], more?: Partial<GeneralView>) => ({ ...made, view: view(state, more, plain(rendered)) });

    const { result } = print;
    if (!result) return shown('printing');
    const failed = (state: GeneralView['state'], reason: string, action: GeneralView['action']) => ({ ...shown(state, { reason, action }), failed: true });
    if ('error' in result) {
      return result.error instanceof PrintFailed && result.error.stage === 'launch'
        ? failed('chrome-failed', "Can't make the PDF: Chrome did not start.", 'again')
        : failed('check-failed', NOT_RIGHT, 'again');
    }
    const { check } = result;
    if (check.ok) return { ...shown('ready', { hash: print.hash, check: { pages: check.pages } }), pdf: result.pdf };
    // Only a character and its line can be worded; anything else is a print that went wrong.
    if (check.char === undefined || check.line === undefined) return failed('check-failed', NOT_RIGHT, 'again');
    const no = `The resume font has no “${check.char}”.`;
    const { text } = rendered.lines[check.line];
    // Contact is printed from the application details, not from My career.
    return check.where === 'contact'
      ? failed('check-failed', `${no} Change it in Application answers: “${text}”`, 'profile')
      : failed('check-failed', `${no} Change this line in My career: “${text}”`, 'career');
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

  private start(rendered: Rendered): Print {
    const print = { hash: rendered.hash } as Print;
    print.done = this.printer(rendered).then(
      (made) => void (print.result = made),
      (error: unknown) => {
        // The print logs its own; the name only, as a message can quote the page.
        if (!(error instanceof PrintFailed)) this.log.warn({ event: 'resume-print', stage: 'check', error: error instanceof Error ? error.name : typeof error });
        print.result = { error };
      },
    );
    return (this.print = print);
  }
}
