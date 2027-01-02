// Fill the form (backlog 95, design §4 Server): the rules answer at once, the AI after, and the extension polls. Runs live in memory.
// The page is hostile: policy (leftWhy) runs before any AI input is built, and what the AI writes is checked before it is shown.
// Logs carry counts and ids, never a label or a value.
import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy } from '@nestjs/common';
import { ApplyEssayOutput, ApplyMapOutput, copy, localDay, ParseOutput, postingOf, prompts, stripTracking, type ApplyDetails, type FillField, type FillItem, type FillLinked, type FillReply, type FillResume, type FillResumeInfo, type JobPicks, type LeftWhy, type SavedAnswer } from '@jh/shared';
import { asc, and, eq } from 'drizzle-orm';
import { mapMain, mapVol } from './ai-map';
import { withFolders, type Models } from '../ai/models';
import { runTask } from '../ai/tasks';
import { FOLDERS_FOR, type FoldersFor } from '../ai-tools/ai-tools.service';
import { FolderUse } from '../context-folders/context-folders';
import { heldCount } from './held';
import { applyAi, classOf, fillsSelfId, mapInputs, resolveRules, type FillPlan, type VolIn } from './resolve';
import { SavedAnswers } from './saved-answers';
import type { DbHandle } from '../db/db';
import { profile, runs } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK, newestDone, originalLabel } from '../jobs/jobs.service';
import { LinksService } from '../jobs/links.service';
import { pickOf, type About } from '../jobs/picks';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { storedApply } from '../profile/profile.service';
import { readCareer } from '../career/state';
import { hasOwn, resumeFor, type ResumeFile } from '../resumes/current';
import { JobResumeService } from '../resumes/job-resume.service';
import type { Gap } from '@jh/shared/form-scan';
import { dropAttached, isLocked, noteAttached } from '../resumes/sent';
import { storedObject } from '../stored-json';
import { jobForPage } from './job-for-page';
import { clean, leaks, leftWhy, mayTell } from './policy';

export type FillBody = { pageUrl: string; frameUrl?: string; /** The page's title: it says which of the user's jobs the page may be. */ title?: string; jobId?: number; resume?: FillResume; /** A file of `resume` is in the form already. */ attached?: true; fields: FillField[]; /** The extension can show an essay draft before it goes in (backlog 300). */ drafts?: true; /** What the form asks and the reader could not read. */ gaps?: Pick<Gap, 'kind' | 'required'>[] };
/** For the log (backlog 5): which site it was, and why what is open is open. Never a question, a value or an address. */
const sizeUp = (b: FillBody, items: FillItem[]) => {
  const tally = (all: string[]) => Object.fromEntries([...new Set(all)].map((k) => [k, all.filter((x) => x === k).length]));
  return {
    site: URL.parse(b.frameUrl ?? b.pageUrl)?.hostname ?? null,
    gaps: tally((b.gaps ?? []).map((g) => (g.required ? `${g.kind}*` : g.kind))),
    left: tally(items.flatMap((i) => (i.state === 'left' ? [i.why] : []))),
  };
};
type PageRef = Pick<FillBody, 'pageUrl' | 'frameUrl' | 'title'>;
/** `attached`: a file went into the form, for the job it was on. `on`: that job, where the page does not say it: after a yes to a question, or a change made in the app. */
type MovedPage = PageRef & { attached?: true; on?: number };
/** The address that stands for the form, as "Add to Job hunt" sends it: its posting's own link, else the page's. */
const linkOf = (b: PageRef) => [b.frameUrl, b.pageUrl].flatMap((u) => (u && postingOf(u)?.id ? [postingOf(u)!.url] : []))[0] ?? stripTracking(b.pageUrl);
export const aboutPage = (b: PageRef): About => ({ title: b.title?.slice(0, 500) ?? null, board: [b.frameUrl, b.pageUrl].map((u) => u && postingOf(u)?.board).find(Boolean) || null });
type Job = NonNullable<FillReply['job']> & { description: string };
type Run = { id: string; at: number; ac: AbortController; job: FillReply['job']; maybe: FillReply['maybe']; resume?: FillResumeInfo; items: Map<string, FillItem>; foldersFailed?: true; /** By field: writes its essay again without the context folders. */ plain: Map<string, () => Promise<void>> };
/** A field as the rules and the prompts read it (cleaned), with the page's own option texts, which are what goes back. */
type Asked = FillField & { own: string[]; same: boolean };

/** The app's data folder, where the uploaded resume is. */
export const FILL_HOME = Symbol('FILL_HOME');
/** Left for the user, but the rules may still answer one from the user's own words; it never goes to the AI. */
const BY_RULES: ReadonlySet<LeftWhy> = new Set(['you', 'consent', 'signature', 'pay']);
const MAX_FIELDS = 100;
const MAX_DRAFTS = 8;
const AT_ONCE = 2;
const MAX_LIVE = 5;
const MAX_DONE = 20;
/** A longer list, in options or in characters of option text, is not put in a prompt. */
const MAX_LIST = 200;
const MAX_LIST_TEXT = 20_000;
const KEEP_MS = 30 * 60_000;
const MAX_RESUME = 10 * 1024 * 1024;

/** Caps cut, they never refuse the form. A cut text the rules read is marked, and policy leaves a marked field. */
export function capped(f: FillField): FillField {
  // ponytail: attrs gets 1000, not the design's 300: the reader's own attrs is 300 of page text plus, under an Ashby title, the whole question.
  // A label of 300 is one the reader already cut.
  const cut = f.cut || f.label.length >= 300 || f.attrs.length > 1000 || f.section.length > 300 || (f.name?.length ?? 0) > 300
    || (f.placeholder?.length ?? 0) > 500 || f.options.length > 1000 || f.options.some((o) => o.length > 500);
  const to = (n: number) => (s: string) => s.slice(0, n);
  const value = to(5000);
  return {
    ...f, ...(cut && { cut: true as const }),
    label: to(300)(f.label), attrs: to(1000)(f.attrs), section: to(300)(f.section), name: f.name && to(300)(f.name),
    placeholder: f.placeholder && to(500)(f.placeholder), options: f.options.slice(0, 1000).map(to(500)),
    value: value(f.value), formValue: value(f.formValue),
    ...(f.chosen && { chosen: f.chosen.slice(0, 1000).map(value) }),
    ...(f.formValues && { formValues: f.formValues.slice(0, 1000).map(value) }),
    ...(f.optionValues && { optionValues: f.optionValues.slice(0, 1000).map(value) }),
    ...(f.optionNames && { optionNames: f.optionNames.slice(0, 1000).map(to(500)) }),
  };
}

/** Invisible characters must not change what a question is taken for: "Refer\u200bence contact" is a reference. */
const cleaned = (f: FillField): Asked => {
  const options = f.options.map(clean);
  // Cleaning can make options read alike ("102" and "10²", vowel marks), so a cleaned one no longer says which was meant. Such a list is
  // read as a box with no options: not sent, and a rule hands back its own words, which must be one of the page's options (`filled`).
  // An option the page lists twice is one answer, not two that read alike.
  const same = new Set(options).size < new Set(f.options.map((o) => o.trim())).size;
  return {
    ...f, own: f.options, same, ...(same && { kind: 'combobox' as const }),
    label: clean(f.label), section: clean(f.section), attrs: clean(f.attrs), name: f.name && clean(f.name),
    placeholder: f.placeholder && clean(f.placeholder), options: same ? [] : options,
  };
};
const LISTS: ReadonlySet<FillField['kind']> = new Set(['select', 'radio', 'checkbox', 'buttons', 'combobox']);
/** A field answered with one of its own options. */
const picks = (f: FillField) => f.options.length > 0 && LISTS.has(f.kind);
/** Whether the AI may be asked: a list only when we read its options (they may be all that says what it asks), and none too long to send. */
const askable = (f: FillField) => (!LISTS.has(f.kind) || f.options.length > 0) && f.options.length <= MAX_LIST && f.options.join('').length <= MAX_LIST_TEXT;
/** What a plan puts in the field; undefined for one that asks, skips or keeps. */
const valueOf = (p: FillPlan) => (p.action === 'fill' || p.action === 'select' || p.action === 'check' ? p.value : undefined);

const left = (f: FillField, why: LeftWhy): FillItem => ({
  id: f.id, required: f.required, state: 'left', why, ...((why === 'trap' || why === 'ai-use') && { aimed: true as const }),
});
const filled = (f: Asked, value: string, from: 'details' | 'ai', quote?: string, mark?: { from: 'ai' } & ({ basis: 'guess' } | { basis: 'self-id'; answer: string })): FillItem => {
  // The extension's setter goes past maxlength, so the check is here.
  if (f.maxLength !== undefined && value.length > f.maxLength) return left(f, 'too-long');
  let option = picks(f) ? f.options.indexOf(value) : -1;
  if (f.same) {
    option = f.own.findIndex((o) => o.trim() === value.trim());
    if (option < 0) return left(f, 'no-answer');
  }
  return { id: f.id, required: f.required, state: 'fill', value: f.own[option] ?? value, from, ...(option >= 0 && { option }), ...(quote && { quote }), ...mark };
};
/** Why the rules could not answer: their question to the user, as a reason. */
const asked = (p: FillPlan): LeftWhy =>
  p.ask?.aim ?? (p.aimed ? (p.source === 'aimed' ? 'trap' : 'ai-use') : p.ask?.reason === 'voluntary' ? 'voluntary' : 'no-answer');

@Injectable()
export class FillService implements OnModuleDestroy {
  private readonly log = new Logger('fill');
  private readonly live = new Map<string, Run>();

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    private readonly answers: SavedAnswers,
    @Inject(FILL_HOME) private readonly home: string,
    private readonly jobResumes: JobResumeService,
    private readonly links: LinksService,
    @Inject(FOLDERS_FOR) private readonly foldersFor: FoldersFor,
  ) {}

  onModuleDestroy() {
    for (const r of this.live.values()) r.ac.abort();
    this.live.clear();
  }

  async start(b: FillBody): Promise<FillReply> {
    this.sweep();
    const found = jobForPage(this.handle, b);
    // A job number alone is only a question; `jobId` is the user's yes to it, and no other id is believed.
    const jobId = found && ('job' in found ? found.job : b.jobId === found.maybe ? found.maybe : null);
    const job = jobId === null ? null : this.jobOf(jobId);
    const guess = found && 'maybe' in found && jobId === null ? this.jobOf(found.maybe) : null;
    // A page the app has on no job: the one job whose company and title it shows (backlog 69). A yes links it.
    const likely = !found && b.fields.length > 0 && b.title ? this.links.likely(aboutPage(b)) : null;
    const close = likely && this.jobOf(likely.id);
    // "Is this <title> at <company>?" cannot be asked without both.
    const maybe = [guess, close].find((j) => j?.title && j.company) ?? null;

    // Which resume (backlog 249). A job's own goes in only for a job we are sure of, and only as the record has it today; otherwise the
    // user says which, and until then nothing that reads a resume is filled. `b.resume`: what this form got before, or the user's answer.
    const own = job !== null && b.fields.length > 0 && b.resume !== 'general' && hasOwn(this.handle, job.id);
    const outdated = own ? await this.jobResumes.outOfDate(job.id) : null;
    if (own) await this.jobResumes.withFile(job.id);
    // No await from here: one read, so the file, the answers, the drafts and the quote check agree.
    const old = outdated?.serious && b.resume === undefined && hasOwn(this.handle, job!.id) ? outdated : null;
    const unsure = !!maybe && b.resume === undefined && hasOwn(this.handle, maybe.id);
    const waits = !!old || unsure;
    const resumed = resumeFor(this.handle, this.home, b.resume === 'general' ? null : job);
    const resume = resumed.text;

    const prof = this.handle.db.select().from(profile).where(eq(profile.id, 1)).get()!;
    const details = storedApply(prof.applyJson);
    const saved = this.answers.list();

    const run: Run = {
      id: randomUUID(), at: this.now(), ac: new AbortController(), items: new Map(), plain: new Map(),
      job: job && { id: job.id, title: job.title, company: job.company, read: job.read, ...this.links.about(job.id, !!found?.other) },
      maybe: maybe ? { id: maybe.id, title: maybe.title, company: maybe.company, ...(unsure && { resume: true }), ...(likely && { link: `${pickOf(likely).standing}, from ${pickOf(likely).site}` }) } : undefined,
    };
    const seen = new Set<string>();
    const fields = b.fields.filter((f) => !seen.has(f.id) && !!seen.add(f.id)).map(capped);
    const open: Asked[] = [];
    const leftAs = new Map<string, LeftWhy>(); // what leftWhy left: none of these goes to the AI
    const on = fillsSelfId(details);
    fields.forEach((f, i) => {
      // The map holds the form's order from here on. leftWhy reads the page's own text: it cleans for itself, and a trap may hang on a line break.
      const why = i < MAX_FIELDS ? leftWhy(f, on) : 'cut';
      run.items.set(f.id, left(f, why ?? 'no-answer'));
      if (!why || BY_RULES.has(why)) open.push(cleaned(f));
      if (why) leftAs.set(f.id, why);
    });

    // Any path: the rules only pick the file field; the bytes are read below, and a missing file says so there.
    const { plans, leftover } = resolveRules(open, { details, resumeName: 'saved', saved, answers: {}, today: localDay(new Date(this.now())) });
    const byId = new Map(open.map((f) => [f.id, f]));
    const essays: Asked[] = [];
    for (const p of plans) {
      const f = byId.get(p.fieldId)!;
      const value = valueOf(p);
      const w = leftAs.get(f.id);
      // Never ticked or signed for the user: what they typed stays, and a consent question may take a profile value.
      if ((w === 'consent' || w === 'signature') && p.action !== 'keep' && !(w === 'consent' && p.source === 'profile')) run.items.set(f.id, left(f, w));
      else if (p.action === 'keep') run.items.set(f.id, { id: f.id, required: f.required, state: 'keep' });
      else if (p.action === 'upload') run.items.set(f.id, waits ? left(f, 'needs-resume') : this.resume(f, resumed.file));
      else if (value !== undefined) {
        // Their saved answer on an "only you" or pay question is tagged with that question, to be checked.
        const own = (w === 'you' || w === 'pay') && p.savedId !== undefined ? saved.find((x) => x.id === p.savedId) : undefined;
        // 305: a rule that reads an answer out of a profile detail is not a detail the person stated, so it is shown as a guess to check.
        const it = filled(f, value, 'details', undefined, p.guess && { from: 'ai', basis: 'guess' });
        run.items.set(f.id, it.state !== 'fill' ? (w && it.state === 'left' && it.why === 'no-answer' ? left(f, w) : it) : own ? { ...it, from: 'ai', basis: 'saved', saved: own.question } : it);
      } else if (w) run.items.set(f.id, left(f, w));
      else if (p.ask?.reason === 'essay' && !p.ask.aim) essays.push(f);
      else run.items.set(f.id, left(f, classOf(f).startsWith('other:') ? 'other-person' : asked(p)));
    }

    // Only plain fields, and voluntary ones with the switch on: another person's answer is never told to the AI (mayTell), so it has nothing to answer their fields from.
    // The main call gets the plain ones; `vol` is one call per self-identification field, with only its own detail.
    // Off, the class alone must not earn a call: it reads "Vete-ran status" without the hyphen, and policy does not.
    const input = mapInputs(leftover.filter((f) => !leftAs.has(f.id) && (classOf(f) === 'plain' || (on && classOf(f).startsWith('voluntary'))) && askable(f)), details, saved.filter(mayTell));
    const asks = waits ? [] : (input.mainFields as Asked[]);
    const held = new Set(waits ? input.mainFields : []);
    const vol = input.vol;
    const inAi = new Set([...asks, ...vol.map((v) => v.field)]);
    // A field neither call takes is left as the rules would ask it.
    for (const f of leftover)
      run.items.set(f.id, inAi.has(f) ? { id: f.id, required: f.required, state: 'pending', essay: false }
        : left(f, held.has(f) ? 'needs-resume' : leftAs.get(f.id) ?? asked(applyAi([f], null)[0])));

    const ready = job?.read === 'ready';
    essays.forEach((f, i) => run.items.set(f.id, !ready ? left(f, 'needs-job') : waits ? left(f, 'needs-resume') : i < MAX_DRAFTS ? { id: f.id, required: f.required, state: 'pending', essay: true } : left(f, 'busy')));
    const drafts = ready && !waits ? essays.slice(0, MAX_DRAFTS) : [];

    if ((asks.length || drafts.length || vol.length) && [...this.live.values()].filter((r) => this.pending(r)).length >= MAX_LIVE)
      throw new ConflictException('Too many forms at once. Finish one first.');
    if (readCareer(this.handle).enabled) {
      const items = [...run.items.values()];
      const inForm = items.some((i) => i.state === 'file');
      if (old && items.some((i) => i.state === 'left' && i.why === 'needs-resume')) run.resume = { ask: { what: old.what, ...(isLocked(this.handle, job!.id) && { locked: true }) } };
      else if (inForm || asks.length || drafts.length) run.resume = { used: { source: resumed.source, name: resumed.name, ...(outdated && !outdated.serious && resumed.source === 'job' && { changed: true }) } };
      // What "I applied" will keep as sent; also a file that went in before the form's job was known.
      if (job && (inForm || b.attached)) noteAttached(this.handle, job, resumed, new Date(this.now()), !inForm);
    }
    this.live.set(run.id, run);
    this.trim();
    this.log.log({ event: 'fill', id: run.id, job: job?.id ?? null, fields: fields.length, asked: asks.length, voluntary: vol.length, drafts: drafts.length, held: heldCount(fields), ...sizeUp(b, [...run.items.values()]) });

    if (asks.length) void this.guarded(run, asks, () => this.map(run, input, job, resume, saved, details)).then(() => this.trim());
    if (vol.length) void this.guarded(run, vol.map((v) => v.field), () => this.vol(run, vol, job)).then(() => this.trim());
    if (job && drafts.length) void this.draft(run, drafts, job, resume, saved, details, prof.essayInstructions, !!b.drafts).then(() => this.trim());
    return this.reply(run);
  }

  /** The user's jobs to pick from, for the page. */
  picks(b: PageRef): JobPicks {
    return this.links.picks(aboutPage(b));
  }

  /** The page becomes another post of the job the user picked. */
  link(b: MovedPage & { jobId: number }): FillLinked {
    const was = this.onJob(b);
    const r = this.links.link(b.jobId, linkOf(b), { picked: true });
    // A try whose reply was lost: the form has still to be told, and what it holds may be of the job before.
    if (r.state === 'here') return { own: true, ...this.left(null, b, b.jobId) };
    if (r.state !== 'linked') return { refused: r.state === 'kept' ? copy.links.kept[r.why]([r.job.title, r.job.company].filter(Boolean).join(', ')) : copy.links.failed };
    return { change: r.change, ...this.left(was, b, r.into.id), ...(r.from && { from: r.from.title }) };
  }

  unlink(b: MovedPage): FillLinked {
    const was = this.onJob(b);
    const { change } = this.links.unlink([linkOf(b), b.pageUrl]);
    return { change, ...this.left(was, b, this.onJob(b)) };
  }

  undoLink(b: MovedPage & { change: number }): FillLinked {
    const was = this.onJob(b);
    this.links.undo(b.change);
    return { change: b.change, ...this.left(was, b, this.onJob(b)) };
  }

  private onJob(b: PageRef): number | null {
    const at = jobForPage(this.handle, b);
    return at && 'job' in at ? at.job : null;
  }

  /** The page went from the job `was` to `now`: a job it left was sent nothing by it, and its own resume goes, or the new one's comes. */
  private left(was: number | null, { attached, on }: MovedPage, now: number | null): { own?: true; off?: true } {
    for (const id of new Set([was, on])) if (attached && id != null && id !== now) dropAttached(this.handle, id);
    return { ...([was, on, now].some((id) => id != null && hasOwn(this.handle, id)) && { own: true }), ...(now === null && { off: true }) };
  }

  get(id: string): FillReply {
    this.sweep();
    const run = this.live.get(id);
    if (!run) throw new NotFoundException('That form is no longer being filled.');
    return this.reply(run);
  }

  /** "Write it without my files": that essay again, from the resume only. Its draft is the extension's to keep. */
  plain(id: string, field: string): FillReply {
    this.get(id);
    const run = this.live.get(id)!;
    const again = run.plain.get(field);
    const item = run.items.get(field);
    if (!again || !item) throw new NotFoundException('That answer has no draft from your files.');
    if (item.state !== 'pending') {
      run.items.set(field, { id: field, required: item.required, state: 'pending', essay: true });
      void again().then(() => this.trim());
    }
    return this.reply(run);
  }

  stop(id: string): void {
    this.live.get(id)?.ac.abort();
    this.live.delete(id);
  }

  private pending(r: Run): boolean {
    return [...r.items.values()].some((i) => i.state === 'pending');
  }

  /** Finished runs are only kept to be polled: the oldest go first. A run with something pending is never dropped. */
  private trim() {
    for (const r of [...this.live.values()].filter((r) => !this.pending(r)).slice(0, -MAX_DONE)) this.stop(r.id);
  }

  // ponytail: swept on the next call, so an idle app keeps a finished run in memory until then.
  private sweep() {
    for (const r of this.live.values()) if (this.now() - r.at >= KEEP_MS) this.stop(r.id);
  }

  private reply(run: Run): FillReply {
    const items = [...run.items.values()];
    // The resume's bytes go out once, and are not kept after that.
    for (const i of items) if (i.state === 'file' && i.base64) run.items.set(i.id, { ...i, base64: '' });
    return { id: run.id, job: run.job, ...(run.foldersFailed && { foldersFailed: true }), ...(run.resume && { resume: run.resume }), ...(run.maybe && { maybe: run.maybe }), items };
  }

  private resume(f: FillField, file: ResumeFile | null): FillItem {
    if (!file || file.buffer.length > MAX_RESUME) return left(f, 'no-file');
    return { id: f.id, required: f.required, state: 'file', name: file.name, base64: file.buffer.toString('base64') };
  }

  private jobOf(id: number): Job {
    const rs = this.handle.db.select().from(runs).where(and(eq(runs.jobId, id), eq(runs.kind, 'read'))).orderBy(asc(runs.id)).all();
    const post = ParseOutput.safeParse(storedObject(newestDone(rs, 'read')?.outputJson));
    const description = post.success ? post.data.description.trim() : '';
    const state = rs.at(-1)?.state;
    const read = description ? 'ready' : state === 'queued' || state === 'running' ? 'reading' : 'failed';
    const label = originalLabel(this.handle.db, id) ?? { company: '', title: '' };
    return { id, ...label, read, description };
  }

  private async map(run: Run, input: ReturnType<typeof mapInputs>, job: Job | null, resume: string | null, saved: SavedAnswer[], details: ApplyDetails) {
    const { plans, out } = await mapMain(input, { resume, details, saved, call: async (i) => {
      const r = await this.call(run, 'applyMap', () => runTask(this.models, 'applyMap', prompts.applyMap({ ...i, job: { company: job?.company ?? '', title: job?.title ?? '' }, resume }), ApplyMapOutput, run.ac.signal));
      return { out: r?.output ?? null, error: null };
    } });
    (input.mainFields as Asked[]).forEach((f, i) => {
      const p = plans[i];
      const value = valueOf(p);
      run.items.set(f.id, value === undefined ? left(f, out ? asked(p) : 'ai-failed') : filled(f, value, 'ai', p.quote, p.guess && { from: 'ai', basis: 'guess' }));
    });
  }

  /** Each self-identification field in its own call, without the resume; a value is only ever one of the field's options (applyAi). */
  private async vol(run: Run, vol: VolIn[], job: Job | null) {
    const results = await mapVol(vol, (input) => {
      const prompt = prompts.applyMap({ ...input, job: { company: job?.company ?? '', title: job?.title ?? '' }, resume: null });
      return this.call(run, 'applyMap-voluntary', () => runTask(this.models, 'applyMap', prompt, ApplyMapOutput, run.ac.signal))
        .then((r) => ({ out: r?.output ?? null, error: null }));
    }, run.ac.signal);
    for (const [n, { field, plan }] of results.entries()) {
      const f = field as Asked;
      const value = valueOf(plan);
      // It was sent, so no answer is never 'voluntary' ("Never sent to the AI").
      run.items.set(f.id, value === undefined ? left(f, 'ai-failed') : filled(f, value, 'ai', undefined, { from: 'ai', basis: 'self-id', answer: vol[n].input.fields[0].detail! }));
    }
  }

  private async draft(run: Run, fields: Asked[], job: Job, resume: string | null, saved: SavedAnswer[], details: ApplyDetails, instructions: string | null, drafts: boolean) {
    // Text of the person's own files goes to no page unseen: only an extension that shows the draft first gets them used.
    const folders = drafts ? this.foldersFor('essay') : { servers: [], refused: false };
    if (folders.refused) run.foldersFailed = true;
    const write = async (f: Asked, servers: ReturnType<FoldersFor>['servers']): Promise<FillItem> => {
      const use = new FolderUse();
      const own = servers.length > 0;
      const prompt = prompts.applyEssay({ question: f.label, job: { company: job.company, title: job.title, description: job.description }, resume, max: f.maxLength, instructions, ...(own && { folders: true, calls: servers[0].calls }) });
      const out = await this.call(run, 'applyEssay', () => runTask(own ? withFolders(this.models, 'applyEssay', { servers, use }) : this.models, 'applyEssay', prompt, ApplyEssayOutput, run.ac.signal));
      if (own) this.log.log({ event: 'fill-folders', id: run.id, read: use.read.size, matched: use.matched.size, failed: use.failed });
      const text = out?.output.text.trim();
      if (!out || (out.mcpAttached && !own)) return left(f, 'ai-failed');
      if (out.output.aimedAtAi) return left(f, 'trap');
      if (!text || leaks(text, { essay: true, saved, details })) return left(f, 'no-answer');
      const it = filled(f, text, 'ai');
      if (!use.any) {
        if (use.failed) run.foldersFailed = true;
        return it;
      }
      return it.state === 'fill' ? { id: f.id, required: f.required, state: 'draft', value: it.value, files: use.files() } : it;
    };
    const todo = [...fields];
    const worker = async () => {
      for (let f = todo.shift(); f && !run.ac.signal.aborted; f = todo.shift()) {
        const asked = f;
        if (folders.servers.length) run.plain.set(asked.id, () => this.guarded(run, [asked], async () => { run.items.set(asked.id, await write(asked, [])); }));
        await this.guarded(run, [asked], async () => { run.items.set(asked.id, await write(asked, folders.servers)); });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  }

  /** Background work nobody awaits: a throw would end the process, so what it left pending is failed instead. */
  private async guarded(run: Run, fields: FillField[], work: () => Promise<void>) {
    try {
      await work();
    } catch (e) {
      this.log.log({ event: 'fill-error', id: run.id, error: e instanceof Error ? e.name : 'unknown' });
      for (const f of fields) if (run.items.get(f.id)?.state === 'pending') run.items.set(f.id, left(f, 'ai-failed'));
    }
  }

  /** An AI call, null when it failed or was stopped: logged by name, never by message. */
  private async call<T>(run: Run, call: string, f: () => Promise<T>): Promise<T | null> {
    const t0 = Date.now();
    try {
      const out = await f();
      this.log.log({ event: 'fill-ai', id: run.id, call, ok: true, ms: Date.now() - t0 });
      return out;
    } catch (e) {
      this.log.log({ event: 'fill-ai', id: run.id, call, ok: false, error: e instanceof Error ? e.name : 'unknown', ms: Date.now() - t0 });
      return null;
    }
  }
}
