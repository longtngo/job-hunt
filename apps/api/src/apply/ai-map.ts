// The AI step after the rules (backlog 28): the main applyMap call (plain fields, the saved answers it may be told) and its
// checks (`mapMain`, used by Apply for me and Fill the form), and one voluntary call per field, with only its own detail
// (`mapVol`, both too). `mapLeftover` is Apply for me's and the matching probe's.
import { type ApplyDetails, ApplyMapOutput, prompts, type SavedAnswer } from '@jh/shared';
import type { Models } from '../ai/models';
import { runTask } from '../ai/tasks';
import { leaks, mayTell } from '../fill/policy';
import type { Field } from './extract';
import { clean } from '@jh/shared/private-answers';
import { seriousTopics } from './held';
import { applyAi, classOf, entry, type FillPlan, listed, mapInputs, type MapIn, type MapOut, type ResolveCtx, type VolIn } from './resolve';

const count = (fields: Field[]): Record<string, number> => {
  const c: Record<string, number> = {};
  for (const f of fields) {
    const k = classOf(f).split(':')[0];
    c[k] = (c[k] ?? 0) + 1;
  }
  return c;
};

export type MapLog = (event: Record<string, unknown>) => void;
/** One event per call that had fields: class counts (a voluntary call: only how many), the form's `held` fields and, for a failed call, the error's name; never a label, value, detail, saved text or message. */
function logCall(log: MapLog | undefined, call: 'main' | 'voluntary', fields: Field[], out: MapOut | null, error: string | null, plans: FillPlan[], held?: number): void {
  if (!log || !fields.length) return;
  const kept = new Set(plans.filter((p) => p.source === 'guess').map((p) => p.fieldId));
  // A voluntary call's fields are never split by class: the class would tell what was asked.
  const tally = (fs: Field[]): Record<string, number> => (call === 'main' ? count(fs) : fs.length ? { voluntary: fs.length } : {});
  log({ event: 'applyMap', call, ok: out !== null, ...(error ? { error } : {}), sent: tally(fields), kept: tally(fields.filter((f) => kept.has(f.id))), rejected: tally(fields.filter((f) => !kept.has(f.id))), flagged: plans.filter((p) => p.aimed || p.ask?.aim).length, ...(held ? { held } : {}) });
}

type Mapped = { out: MapOut | null; error: string | null };
/** Voluntary calls running at once: each is its own model process. */
const AT_ONCE = 4;

/** Every voluntary input in its own call, so one failing call leaves only its own field unfilled. Results are in field order; after an abort no further call starts. */
export async function mapVol(vol: VolIn[], call: (input: MapIn) => Promise<Mapped>, signal?: AbortSignal): Promise<(Mapped & { field: Field; plan: FillPlan })[]> {
  const results: (Mapped & { field: Field; plan: FillPlan })[] = [];
  // one iterator shared by the workers, so each input is taken once
  const todo = vol.entries();
  const worker = async () => {
    for (const [n, { field, input }] of todo) {
      const r = signal?.aborted ? { out: null, error: 'AbortError' } : await call(input);
      results[n] = { field, plan: applyAi([field], r.out)[0], ...r };
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return results;
}

const MIN_QUOTE = 12;
const STOP_WORDS = new Set('a an and any are as at be been by can could did do does for from has have how i if in is it its me my no not of on or our please should so tell that the their them then there these this those to us was we were what when where which who why will with would yes you your'.split(' '));
const wordsOf = (s: string) => clean(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP_WORDS.has(w));
const sharesWord = (a: string, b: string) => { const x = new Set(wordsOf(b)); return wordsOf(a).some((w) => x.has(w)); };
const lower = (s: string) => clean(s).toLowerCase();
/** `inner` stands in `outer` between word bounds; 3+ characters, not a bare yes / no / number. */
const holds = (outer: string, inner: string): boolean => {
  const v = lower(outer);
  const a = lower(inner);
  if (a.length < 3 || /^(?:yes|no)$/.test(a) || /^[\d.,\s]+$/.test(a)) return false;
  for (let i = v.indexOf(a); i >= 0; i = v.indexOf(a, i + 1))
    if (!/[\p{L}\p{N}]/u.test(v[i - 1] ?? ' ') && !/[\p{L}\p{N}]/u.test(v[i + a.length] ?? ' ')) return true;
  return false;
};
type Row = MapOut['fields'][number];
type Given = { sent: SavedAnswer[]; saved: SavedAnswer[]; resume: string | null; details: ApplyDetails };
/** One field of the main reply, checked, for both fillers; `plan` is applyAi's for it. A named saved answer is put in by us, only
 * for a question that shares a word with its own and, on a serious question, names its topics. Unknown: asked or skipped. */
function checked(f: Field, a: Row | undefined, plan: FillPlan, o: Given): FillPlan {
  if (!a || a.aimedAtAi || a.basis === 'unknown') return plan;
  const unknown = applyAi([f], null)[0];
  const quote = a.quote?.trim() ?? '';
  const quoted = a.basis === 'resume' && lower(quote).length >= MIN_QUOTE && lower(o.resume ?? '').includes(lower(quote));
  const named = o.sent[a.saved ?? -1];
  // A serious question takes an answer only from a source naming every topic it asks, whatever basis is claimed.
  const serious = seriousTopics(f);
  const states = (source: string) => serious.every((t) => t.test(clean(source)));
  if (serious.length && !(quoted && states(quote)) && !(named && states(named.question))) return unknown;
  const tagged = (p: FillPlan): FillPlan => ({ ...p, ...(quoted && { quote }), ...(a.basis === 'guess' && { guess: true as const }) });
  if (listed(f)) return tagged(plan);
  if (a.saved != null || a.basis === 'saved') {
    return named && states(named.question) && sharesWord(f.label, named.question) ? { fieldId: f.id, action: 'fill', value: named.answer, source: 'guess', savedId: named.id } : unknown;
  }
  const { value } = plan;
  if (value === undefined) return plan;
  const known = [...Object.values(o.details).filter((d): d is string => typeof d === 'string'), o.resume ?? ''];
  if (o.sent.some((s) => holds(value, s.answer) && !known.some((k) => holds(k, s.answer)) && !sharesWord(f.label, s.question))) return unknown;
  // Neither what the profile or resume holds nor a saved answer to a question like this one is a leak.
  const askedFor = (s: SavedAnswer) => known.some((k) => holds(k, s.answer)) || o.sent.some((x) => x.id === s.id && sharesWord(f.label, x.question));
  if (leaks(value, { essay: false, saved: o.saved.filter((s) => !askedFor(s)), details: o.details })) return unknown;
  return tagged(plan);
}
/** One main call, checked. */
export async function mapMain(input: { main: MapIn; mainFields: Field[]; sent: SavedAnswer[] }, o: { call: (input: MapIn) => Promise<Mapped>; resume: string | null; details: ApplyDetails; saved: SavedAnswer[] }): Promise<Mapped & { plans: FillPlan[] }> {
  const r = input.mainFields.length ? await o.call(input.main) : { out: null, error: null };
  const plans = applyAi(input.mainFields, r.out).map((p, i) => checked(input.mainFields[i], r.out?.fields.find((a) => a.id === p.fieldId), p, { sent: input.sent, saved: o.saved, resume: o.resume, details: o.details }));
  return { ...r, plans };
}

export async function mapLeftover(
  page: Field[],
  ctx: ResolveCtx,
  o: { models: Models; job: { company: string; title: string }; resume: string | null; signal: AbortSignal; log?: MapLog; /** How many of the form's fields the rules held, for the log. */ held?: number },
): Promise<FillPlan[]> {
  const leftover = page.map(entry);
  const i = mapInputs(leftover, ctx.details, ctx.saved.filter(mayTell));
  const call = (input: MapIn, resume: string | null): Promise<Mapped> =>
    runTask(o.models, 'applyMap', prompts.applyMap({ ...input, job: o.job, resume }), ApplyMapOutput, o.signal).then(
      (r) => ({ out: r.output, error: null }),
      (e: unknown) => ({ out: null, error: e instanceof Error ? e.name : 'unknown' }),
    );
  const [{ out: main, error: mainErr, plans: mainPlans }, vol] = await Promise.all([mapMain(i, { call: (input) => call(input, o.resume), resume: o.resume, details: ctx.details, saved: ctx.saved }), mapVol(i.vol, (input) => call(input, null), o.signal)]);
  o.signal.throwIfAborted();
  // Each call's output fills only the fields that call was sent (I4).
  logCall(o.log, 'main', i.mainFields, main, mainErr, mainPlans, o.held);
  for (const r of vol) logCall(o.log, 'voluntary', [r.field], r.out, r.error, [r.plan]);
  const byId = new Map([...mainPlans, ...vol.map((r) => r.plan)].map((p) => [p.fieldId, p]));
  return leftover.map((f, n) => {
    const p = byId.get(f.id) ?? applyAi([f], null)[0];
    // The page's own label and section on the question: the runner keys on the one and compares the other.
    return p.ask ? { ...p, ask: { ...p.ask, label: page[n].label, context: p.ask.context === f.section ? page[n].section : p.ask.context } } : p;
  });
}
