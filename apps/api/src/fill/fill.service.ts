// Fill the form (backlog 95, design §4 Server): the rules answer at once, the AI after, and the extension polls. Runs live in memory.
// The page is hostile: policy (leftWhy) runs before any AI input is built, and what the AI writes is checked before it is shown.
// Logs carry counts and ids, never a label or a value.
import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy } from '@nestjs/common';
import { ApplyEssayOutput, ApplyMapOutput, ParseOutput, prompts, type ApplyDetails, type FillField, type FillItem, type FillReply, type LeftWhy, type SavedAnswer } from '@jh/shared';
import { asc, and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { mapVol } from '../apply/ai-map';
import type { Models } from '../ai/models';
import { runTask } from '../ai/tasks';
import { ApplyService } from '../apply/apply.service';
import { heldCount } from '../apply/held';
import { applyAi, classOf, fillsSelfId, mapInputs, resolveRules, type FillPlan, type VolIn } from '../apply/resolve';
import { SavedAnswers } from '../apply/saved-answers';
import type { DbHandle } from '../db/db';
import { profile, runs } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK, newestDone, originalLabel } from '../jobs/jobs.service';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { storedApply } from '../profile/profile.service';
import { effectiveText } from '../resumes/current';
import { storedObject } from '../stored-json';
import { jobForPage } from './job-for-page';
import { clean, leaks, leftWhy, mayTell } from './policy';

export type FillBody = { pageUrl: string; frameUrl?: string; jobId?: number; fields: FillField[] };
type Job = NonNullable<FillReply['job']> & { description: string };
type Run = { id: string; at: number; ac: AbortController; job: FillReply['job']; maybe: FillReply['maybe']; items: Map<string, FillItem> };
/** A field as the rules and the prompts read it (cleaned), with the page's own option texts, which are what goes back. */
type Asked = FillField & { own: string[]; same: boolean };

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
const MIN_QUOTE = 12;
const KEEP_MS = 30 * 60_000;
const MAX_RESUME = 10 * 1024 * 1024;

/** The old applyMap reply plus the resume words an answer rests on. The old schema and prompt stay as they are (I12). */
const MapOutput = z.object({ fields: z.array(ApplyMapOutput.shape.fields.element.extend({ quote: z.string().nullable().optional() })) });
type Answer = z.infer<typeof MapOutput>['fields'][number];
const MORE = '\nAlso return for each field "quote": when basis is "resume", the exact words of the resume the value rests on, copied, else null. Basis "guess" means nothing given states the value, "unknown" that you cannot answer: neither value is used, so never call a stated fact a guess or a guess a fact.';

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

const STOP_WORDS = new Set('a an and any are as at be been by can could did do does for from has have how i if in is it its me my no not of on or our please should so tell that the their them then there these this those to us was we were what when where which who why will with would yes you your'.split(' '));
const wordsOf = (s: string) => clean(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP_WORDS.has(w));
const sharesWord = (a: string, b: string) => { const x = new Set(wordsOf(b)); return wordsOf(a).some((w) => x.has(w)); };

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
const lower = (s: string) => clean(s).toLowerCase();
/** What a plan puts in the field; undefined for one that asks, skips or keeps. */
const valueOf = (p: FillPlan) => (p.action === 'fill' || p.action === 'select' || p.action === 'check' ? p.value : undefined);

const left = (f: FillField, why: LeftWhy): FillItem => ({
  id: f.id, required: f.required, state: 'left', why, ...((why === 'trap' || why === 'ai-use') && { aimed: true as const }),
});
const filled = (f: Asked, value: string, from: 'details' | 'ai', quote?: string): FillItem => {
  // The extension's setter goes past maxlength, so the check is here.
  if (f.maxLength !== undefined && value.length > f.maxLength) return left(f, 'too-long');
  let option = picks(f) ? f.options.indexOf(value) : -1;
  if (f.same) {
    option = f.own.findIndex((o) => o.trim() === value.trim());
    if (option < 0) return left(f, 'no-answer');
  }
  return { id: f.id, required: f.required, state: 'fill', value: f.own[option] ?? value, from, ...(option >= 0 && { option }), ...(quote && { quote }) };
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
    private readonly apply: ApplyService,
  ) {}

  onModuleDestroy() {
    for (const r of this.live.values()) r.ac.abort();
    this.live.clear();
  }

  start(b: FillBody): FillReply {
    this.sweep();
    const found = jobForPage(this.handle.db, b);
    // A job number alone is only a question; `jobId` is the user's yes to it, and no other id is believed.
    const jobId = found && ('job' in found ? found.job : b.jobId === found.maybe ? found.maybe : null);
    const job = jobId === null ? null : this.jobOf(jobId);
    const guess = found && 'maybe' in found && jobId === null ? this.jobOf(found.maybe) : null;
    // "Is this <title> at <company>?" cannot be asked without both.
    const maybe = guess?.title && guess.company ? guess : null;

    const prof = this.handle.db.select().from(profile).where(eq(profile.id, 1)).get()!;
    const details = storedApply(prof.applyJson);
    const saved = this.answers.list();
    const resume = effectiveText(this.handle).text; // one read: the answers, the drafts and the quote check agree

    const run: Run = {
      id: randomUUID(), at: this.now(), ac: new AbortController(), items: new Map(),
      job: job && { id: job.id, title: job.title, company: job.company, read: job.read },
      maybe: maybe ? { id: maybe.id, title: maybe.title, company: maybe.company } : undefined,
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
    const { plans, leftover } = resolveRules(open, { details, resumeName: 'saved', saved, answers: {} });
    const byId = new Map(open.map((f) => [f.id, f]));
    const essays: Asked[] = [];
    for (const p of plans) {
      const f = byId.get(p.fieldId)!;
      const value = valueOf(p);
      const w = leftAs.get(f.id);
      // Never ticked or signed for the user: what they typed stays, and a consent question may take a profile value.
      if ((w === 'consent' || w === 'signature') && p.action !== 'keep' && !(w === 'consent' && p.source === 'profile')) run.items.set(f.id, left(f, w));
      else if (p.action === 'keep') run.items.set(f.id, { id: f.id, required: f.required, state: 'keep' });
      else if (p.action === 'upload') run.items.set(f.id, this.resume(f));
      else if (value !== undefined) {
        // Their saved answer on an "only you" or pay question is tagged with that question, to be checked.
        const own = (w === 'you' || w === 'pay') && p.savedId !== undefined ? saved.find((x) => x.id === p.savedId) : undefined;
        const it = filled(f, value, 'details');
        run.items.set(f.id, it.state !== 'fill' ? (w && it.state === 'left' && it.why === 'no-answer' ? left(f, w) : it) : own ? { ...it, from: 'ai', basis: 'saved', saved: own.question } : it);
      } else if (w) run.items.set(f.id, left(f, w));
      else if (p.ask?.reason === 'essay' && !p.ask.aim) essays.push(f);
      else run.items.set(f.id, left(f, classOf(f).startsWith('other:') ? 'other-person' : asked(p)));
    }

    // Only plain fields, and voluntary ones with the switch on: another person's answer is never told to the AI (mayTell), so it has nothing to answer their fields from.
    // The main call gets the plain ones; `vol` is one call per self-identification field, with only its own detail.
    // Off, the class alone must not earn a call: it reads "Vete-ran status" without the hyphen, and policy does not.
    const input = mapInputs(leftover.filter((f) => !leftAs.has(f.id) && (classOf(f) === 'plain' || (on && classOf(f).startsWith('voluntary'))) && askable(f)), details, saved.filter(mayTell));
    const asks = input.mainFields as Asked[];
    const vol = input.vol;
    const inAi = new Set([...input.mainFields, ...vol.map((v) => v.field)]);
    // A field neither call takes is left as the rules would ask it.
    for (const f of leftover)
      run.items.set(f.id, inAi.has(f) ? { id: f.id, required: f.required, state: 'pending', essay: false }
        : left(f, leftAs.get(f.id) ?? asked(applyAi([f], null)[0])));

    const ready = job?.read === 'ready';
    essays.forEach((f, i) => run.items.set(f.id, !ready ? left(f, 'needs-job') : i < MAX_DRAFTS ? { id: f.id, required: f.required, state: 'pending', essay: true } : left(f, 'busy')));
    const drafts = ready ? essays.slice(0, MAX_DRAFTS) : [];

    if ((input.mainFields.length || drafts.length || vol.length) && [...this.live.values()].filter((r) => this.pending(r)).length >= MAX_LIVE)
      throw new ConflictException('Too many forms at once. Finish one first.');
    this.live.set(run.id, run);
    this.trim();
    this.log.log({ event: 'fill', id: run.id, job: job?.id ?? null, fields: fields.length, asked: input.mainFields.length, voluntary: vol.length, drafts: drafts.length, held: heldCount(fields) });

    if (asks.length) void this.guarded(run, asks, () => this.map(run, input, job, resume, saved, details)).then(() => this.trim());
    if (vol.length) void this.guarded(run, vol.map((v) => v.field), () => this.vol(run, vol, job)).then(() => this.trim());
    if (job && drafts.length) void this.draft(run, drafts, job, resume, saved, details).then(() => this.trim());
    return this.reply(run);
  }

  get(id: string): FillReply {
    this.sweep();
    const run = this.live.get(id);
    if (!run) throw new NotFoundException('That form is no longer being filled.');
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
    return { id: run.id, job: run.job, ...(run.maybe && { maybe: run.maybe }), items };
  }

  private resume(f: FillField): FillItem {
    try {
      const file = this.apply.savedResume();
      if (file.buffer.length > MAX_RESUME) return left(f, 'no-file');
      return { id: f.id, required: f.required, state: 'file', name: file.name, base64: file.buffer.toString('base64') };
    } catch (e) {
      if (!(e instanceof ConflictException)) throw e;
      return left(f, 'no-file');
    }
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
    const { mainFields, sent } = input;
    const prompt = prompts.applyMap({ ...input.main, job: { company: job?.company ?? '', title: job?.title ?? '' }, resume }) + MORE;
    const out = await this.call(run, 'applyMap', () => runTask(this.models, 'applyMap', prompt, MapOutput, run.ac.signal));
    const plans = out && applyAi(mainFields, out.output);
    // Only what this call was sent, so an item that has left `pending` is never written again.
    (mainFields as Asked[]).forEach((f, i) => run.items.set(f.id, plans ? this.answered(f, out.output.fields.find((a) => a.id === f.id), plans[i], sent, resume, saved, details) : left(f, 'ai-failed')));
  }

  /** Each self-identification field in its own call, without the resume; a value is only ever one of the field's options (applyAi). */
  private async vol(run: Run, vol: VolIn[], job: Job | null) {
    const results = await mapVol(vol, (input) => {
      const prompt = prompts.applyMap({ ...input, job: { company: job?.company ?? '', title: job?.title ?? '' }, resume: null });
      return this.call(run, 'applyMap-voluntary', () => runTask(this.models, 'applyMap', prompt, ApplyMapOutput, run.ac.signal))
        .then((r) => ({ out: r?.output ?? null, error: null }));
    }, run.ac.signal);
    for (const { field, plan } of results) {
      const f = field as Asked;
      const value = valueOf(plan);
      // It was sent, so no answer is never 'voluntary' ("Never sent to the AI").
      run.items.set(f.id, value === undefined ? left(f, 'ai-failed') : filled(f, value, 'ai'));
    }
  }

  /** One field of the AI's reply, checked. A saved answer in free text is put in by us, by its index, and only for a question that shares a word with it. */
  private answered(f: Asked, a: Answer | undefined, plan: FillPlan, sent: SavedAnswer[], resume: string | null, saved: SavedAnswer[], details: ApplyDetails): FillItem {
    if (a?.aimedAtAi) return left(f, 'trap');
    if (!a || !(a.basis === 'profile' || a.basis === 'resume' || a.basis === 'saved')) return left(f, 'no-answer');
    const byName = !picks(f) && (a.saved != null || a.basis === 'saved');
    const s = byName ? sent[a.saved ?? -1] : undefined;
    if (byName && !(s && sharesWord(f.label, s.question))) return left(f, 'no-answer');
    // applyAi has checked an option is one of the field's.
    const value = byName ? s!.answer : valueOf(plan);
    if (value === undefined) return left(f, 'no-answer');
    if (!picks(f) && leaks(value, { essay: false, saved, named: s?.id, details })) return left(f, 'no-answer');
    const quote = a.quote?.trim() ?? '';
    const found = a.basis === 'resume' && lower(quote).length >= MIN_QUOTE && lower(resume ?? '').includes(lower(quote));
    return filled(f, value, 'ai', found ? quote : undefined);
  }

  private async draft(run: Run, fields: Asked[], job: Job, resume: string | null, saved: SavedAnswer[], details: ApplyDetails) {
    // No MCP server: the draft goes into an employer's page, and report text must not (P13).
    const models: Models = { ...this.models, applyEssay: () => this.models.applyEssay({ mcp: false }) };
    const todo = [...fields];
    const worker = async () => {
      for (let f = todo.shift(); f && !run.ac.signal.aborted; f = todo.shift()) {
        await this.guarded(run, [f], async () => {
          const prompt = prompts.applyEssay({ question: f.label, job: { company: job.company, title: job.title, description: job.description }, resume, max: f.maxLength });
          const out = await this.call(run, 'applyEssay', () => runTask(models, 'applyEssay', prompt, ApplyEssayOutput, run.ac.signal));
          const text = out?.output.text.trim();
          run.items.set(f.id, !out || out.mcpAttached ? left(f, 'ai-failed')
            : out.output.aimedAtAi ? left(f, 'trap')
            : !text || leaks(text, { essay: true, saved, details }) ? left(f, 'no-answer')
            : filled(f, text, 'ai'));
        });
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
