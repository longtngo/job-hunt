// Resolving form values (design §4 step 4, I10, I11, I14, I15): the user's own values are kept, then this run's
// answers (an essay the agent drafted is one), profile rules, voluntary fields from the profile only, saved answers; salary and
// undrafted essays are asked; the rest
// goes to the AI, whose values land on options only, and whatever it does not know is asked (required) or skipped.
import type { ApplyDetails, ApplyMapOutput, FieldSource, prompts, Question, SavedAnswer } from '@jh/shared';
import type { z } from 'zod';
import { type Field, isSecret, REQUIRED_MARK } from './extract';
import { longNumber, PHONE, savedKey } from './saved-answers';

export type FillPlan = { fieldId: string; action: 'fill' | 'select' | 'check' | 'upload' | 'keep' | 'skip' | 'ask'; value?: string; source?: FieldSource; ask?: Question };
export type ResolveCtx = {
  details: ApplyDetails;
  resumePath: string | null;
  saved: SavedAnswer[];
  answers: Record<string, { value: string; source: 'asked' | 'essay' | 'essay-edited' | 'drafted' } | { skip: true }>;
};

const OPTION_KINDS = new Set<Field['kind']>(['select', 'radio', 'checkbox', 'buttons']);
/** A field answered with one of its options: an option kind, or a combobox whose options the runner listed (a react-select box). */
const listed = (f: Field): boolean => OPTION_KINDS.has(f.kind) || (f.kind === 'combobox' && f.options.length > 0);
const name = (d: ApplyDetails) => (d.fullName ?? '').split(/\s+/);
// Profile rules match the whole label (lowercase, no punctuation; only the "(required)", "(optional)" and "(e.g. ...)"
// parentheticals dropped, since any other one may name someone else): a rule's value is sent unreviewed, so "Referrer
// email" or "Phone (emergency contact)" must miss and fall through to saved answers, the AI or a question.
const PROFILE: [RegExp, (d: ApplyDetails) => string | undefined][] = [
  [/^(full |legal |your )?name$/, (d) => d.fullName],
  [/^(legal |your )?(name )?(first|given) names?$/, (d) => name(d)[0]],
  [/^(legal |your )?(name )?(last|family) names?$|^surname$/, (d) => name(d).slice(1).join(' ')],
  [/^(your )?email( address)?$/, (d) => d.email],
  [PHONE, (d) => d.phone],
  [/^(city|location|current location|city of residence)$/, (d) => d.city],
  [/^linkedin( profile| url| profile url)?$/, (d) => d.linkedin],
  [/^(website|portfolio|personal website|portfolio url)$/, (d) => d.website],
  [/^(are you )?(legally )?(currently )?authori[sz]ed to work in (the )?(us|usa|united states( of america)?)$/, (d) => d.authorizedUs],
  [/^(will|do|would) you (now or in the future )?require (visa |employment )?sponsorship( for (an )?(employment )?visa( status)?)?( now or in the future)?$/, (d) => d.sponsorship],
  [/^(current )?employment status$|^are you currently employed$/, (d) => d.employment],
  [/^((your )?(earliest |available )?start date|when can you start|earliest (possible )?start)$/, (d) => d.earliestStart],
];
/** A label naming someone else's details, or work ones; tested on the raw label, without the "authorized to work" phrase. */
const NOT_YOURS = /referr|emergency|reference|employer|company|school|manager|extension|experience|office|relocat|hear about|\bwork\b/i;
/** A section or label about another person (C1): never filled from the profile or saved answers, never to the AI. */
const OTHERS = /\b(?:references?|referees?|emergency|next of kin|guarantors?|supervisors?|managers?|spouses?|parents?)\b/i;
/** The detail a voluntary question is answered from; null: always asked. */
const VOLUNTARY: [RegExp, 'gender' | 'race' | 'veteran' | 'disability' | null][] = [
  [/\b(?:genders?|sex)\b/i, 'gender'],
  [/\b(?:races?|ethnic(?:ity)?)\b/i, 'race'],
  [/\bveterans?\b/i, 'veteran'],
  [/\bdisabilit(?:y|ies)\b/i, 'disability'],
  [/\b(?:hispanic|latin[oax]s?|sexual orientation|lgbt|transgender|pronouns?)/i, null],
];
/** Profile details the AI may see: never the voluntary ones (I15). */
const CANDIDATE = ['fullName', 'email', 'phone', 'city', 'linkedin', 'website', 'earliestStart', 'authorizedUs', 'sponsorship', 'employment'] as const;

export const isVoluntary = (label: string): boolean => VOLUNTARY.some(([re]) => re.test(label));
/** Every text the page gave the field (label, id, placeholder, aria-label, title, nearby text), for the voluntary words. */
const ownTexts = (f: Field): string => `${f.label} ${f.attrs}`;
/** The same, plus the option texts of a field answered from its options (`listed`): a question whose options name a voluntary topic is voluntary whatever it is titled. */
const texts = (f: Field): string => (listed(f) ? `${ownTexts(f)}\n${f.options.join('\n')}` : ownTexts(f));
const RESUME = /resume|\bcv\b|curriculum/i;
/** Another document, whatever the section says. */
const OTHER_DOC = /cover|portfolio|transcript|sample|certificate|reference|photo|\bid\b/i;
/** A file field for the resume: its own label says resume, CV or curriculum; else its section or nearby text does and its label names no other document. */
const isResume = (f: Field): boolean => RESUME.test(f.label) || (RESUME.test(`${f.section} ${f.attrs}`) && !OTHER_DOC.test(`${f.label} ${f.section} ${f.attrs}`));
/** The one file field of the page that gets the resume: the first whose own label names it, else the first that can take it. */
export const resumeSlot = (fields: Field[], resumePath: string | null): string | undefined => {
  const slots = resumePath ? fields.filter((f) => f.kind === 'file' && !f.userValue && isResume(f)) : [];
  return (slots.find((f) => RESUME.test(f.label)) ?? slots[0])?.id;
};
/** A label without its trailing required mark ("*", "✱", "(required)"): what a review or record shows. */
export const unmarked = (label: string): string => label.replace(REQUIRED_MARK, '');
export const isSalary = (label: string): boolean => /salary|compensation|pay expectation|desired pay/i.test(label);
export const isEssay = (f: Field): boolean =>
  f.kind === 'textarea' || (f.kind === 'text' && /why |cover letter|tell us|describe|\(\d+ words/i.test(f.label));

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A text compared as its words; one with no letter or digit ("—", "<") as its trimmed text. */
const key = (s: string) => words(s).join(' ') || s.trim();

/** Exact: equal on words (case, hyphens, punctuation and spacing aside); among several, the option whose trimmed text is the answer, else none. Loose: every word of the shorter text is in the other; the best overlap wins, a tie is no match. */
export function matchOption(options: string[], want: string): { option: string; loose: boolean } | null {
  const ww = words(want);
  const k = key(want);
  const same = k ? options.filter((o) => key(o) === k) : [];
  if (same.length) {
    const own = same.find((o) => o.trim().toLowerCase() === want.trim().toLowerCase());
    return same.length === 1 || own !== undefined ? { option: own ?? same[0], loose: false } : null;
  }
  const scored = options.flatMap((o) => {
    const ow = words(o);
    const [short, long] = ow.length <= ww.length ? [ow, ww] : [ww, ow];
    return short.length > 0 && short.every((x) => long.includes(x)) ? [{ o, n: short.length }] : [];
  });
  const top = Math.max(0, ...scored.map((s) => s.n));
  const best = scored.filter((s) => s.n === top);
  return best.length === 1 ? { option: best[0].o, loose: true } : null;
}

const actionOf = (f: Field): FillPlan['action'] => (f.kind === 'select' ? 'select' : OPTION_KINDS.has(f.kind) ? 'check' : 'fill');

/** A plan setting `want`; on an option field only an option of it, matched exactly: an overlap is left to the AI (I10). Null when there is nothing to set. */
function put(f: Field, want: string | undefined, source: FieldSource): FillPlan | null {
  if (!want?.trim()) return null;
  if (!listed(f)) return { fieldId: f.id, action: 'fill', value: want, source };
  const m = matchOption(f.options, want);
  return m && !m.loose ? { fieldId: f.id, action: actionOf(f), value: m.option, source } : null;
}

export const ask = (f: Field, reason: Question['reason'], context: string | null = null): FillPlan => ({
  fieldId: f.id,
  action: 'ask',
  ask: {
    fieldId: f.id,
    label: f.label,
    kind: reason === 'essay' ? 'essay' : listed(f) ? 'choice' : 'text',
    // The select's own placeholder is shown as its empty choice, never offered as an answer.
    options: f.options.filter((_, i) => f.placeholder === null || i !== f.options.indexOf(f.placeholder)),
    required: f.required,
    reason,
    context,
    draft: null,
    rememberable: reason !== 'voluntary' && !isSecret(f),
    placeholder: f.placeholder,
    lookups: 0,
    folders: [],
  },
});
const skip = (f: Field): FillPlan => ({ fieldId: f.id, action: 'skip' });
/** An answer that is no option of the field: asked again for the reason it was asked; an optional field is left blank. */
const reask = (f: Field): FillPlan =>
  isVoluntary(texts(f)) ? ask(f, 'voluntary') : isSalary(f.label) ? ask(f, 'salary') : f.required ? ask(f, 'required') : skip(f);

function rule(f: Field, c: ResolveCtx, resumeId?: string): FillPlan | null {
  if (f.userValue) return { fieldId: f.id, action: 'keep', value: f.value, source: 'typed' };
  if (f.kind === 'file')
    return c.resumePath && f.id === resumeId ? { fieldId: f.id, action: 'upload', value: c.resumePath, source: 'resume-file' } : skip(f);
  const a = c.answers[f.id];
  if (a) return 'skip' in a ? skip(f) : (put(f, a.value, a.source) ?? reask(f));
  if (OTHERS.test(`${f.section} ${f.label}`)) return f.required ? ask(f, 'required', f.section || null) : skip(f);
  const label = savedKey(f.label.replace(/\((optional|e\.?\s?g\b[^)]*)\)/gi, '')).replace(/\./g, ''); // "U.S." is "us" to the profile rules
  const p = NOT_YOURS.test(f.label.replace(/authori[sz]ed to work/gi, '')) ? undefined : PROFILE.find(([re]) => re.test(label));
  const byProfile = p && put(f, p[1](c.details), 'profile');
  if (byProfile) return byProfile;
  // The label picks the profile key; option texts alone only make it voluntary, so it is always asked.
  const own = VOLUNTARY.find(([re]) => re.test(ownTexts(f)));
  const voluntary = !!own || isVoluntary(texts(f));
  if (voluntary) {
    // Voluntary answers are set only on an exact option match: a loose pick could state the opposite.
    const want = own?.[1] && c.details[own[1]];
    const m = want ? matchOption(f.options, want) : null;
    // A Yes/No button pair is always asked: its options are Yes/No, so an exact match could still state the opposite of the question.
    return m && !m.loose && f.kind !== 'buttons' ? { fieldId: f.id, action: actionOf(f), value: m.option, source: 'profile' } : ask(f, 'voluntary');
  }
  const key = savedKey(f.label);
  const s = key ? c.saved.find((x) => x.key === key) : undefined;
  // A saved salary is the user's earlier answer to a question always asked: reviewed like one (`asked`).
  const bySaved = s && put(f, s.answer, isSalary(f.label) ? 'asked' : 'saved');
  if (bySaved) return bySaved;
  if (isSalary(f.label)) return ask(f, 'salary', s ? `Your saved answer: ${s.answer}` : null); // a saved answer that is no option is shown, not lost
  if (isEssay(f)) return ask(f, 'essay');
  if (isSecret(f)) return f.required ? ask(f, 'required') : skip(f); // never to the AI map, never guessed
  return null;
}

export function resolveRules(fields: Field[], ctx: ResolveCtx): { plans: FillPlan[]; leftover: Field[] } {
  const plans: FillPlan[] = [];
  const leftover: Field[] = [];
  const resumeId = resumeSlot(fields, ctx.resumePath);
  for (const f of fields) {
    const p = rule(f, ctx, resumeId);
    if (p) plans.push(p);
    else leftover.push(f);
  }
  return { plans, leftover };
}

/** The AI's values for the leftover fields; `ai` null (error, timeout) leaves every field unknown. */
export function applyAi(leftover: Field[], ai: z.infer<typeof ApplyMapOutput> | null): FillPlan[] {
  return leftover.map((f) => {
    const a = ai?.fields.find((x) => x.id === f.id);
    const p = a && a.value !== null && a.basis !== 'unknown' ? put(f, a.value, 'guess') : null;
    return p ?? (f.required ? ask(f, 'required') : skip(f));
  });
}

/** The applyMap input apart from job and resume: no voluntary detail, field or saved answer (I15), no secret or long-number saved answer. */
export function mapPromptInput(
  leftover: Field[],
  details: ApplyDetails,
  saved: SavedAnswer[],
): Omit<Parameters<typeof prompts.applyMap>[0], 'job' | 'resume'> {
  return {
    fields: leftover
      .filter((f) => !isVoluntary(texts(f)))
      .map((f) => ({ id: f.id, label: f.label, type: f.kind, required: f.required, ...(f.options.length ? { options: f.options } : {}) })),
    candidate: Object.fromEntries(CANDIDATE.flatMap((k) => (details[k] ? [[k, details[k]]] : []))),
    saved: saved.filter((s) => !isVoluntary(s.question) && !isSecret({ name: null, attrs: '', label: s.question }) && !longNumber(s.answer)).map((s) => ({ q: s.question, a: s.answer })),
  };
}
