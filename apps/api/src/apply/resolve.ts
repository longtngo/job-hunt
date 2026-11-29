// Resolving form values (design §4 step 4, I10, I11, I14, I15): the user's own values are kept, then this run's
// answers, profile rules, voluntary fields from the profile only, saved answers; salary and essays are asked; the rest
// goes to the AI, whose values land on options only, and whatever it does not know is asked (required) or skipped.
import type { ApplyDetails, ApplyMapOutput, FieldSource, prompts, Question, SavedAnswer } from '@jh/shared';
import type { z } from 'zod';
import { type Field, isSecret } from './extract';
import { savedKey } from './saved-answers';

export type FillPlan = { fieldId: string; action: 'fill' | 'select' | 'check' | 'upload' | 'keep' | 'skip' | 'ask'; value?: string; source?: FieldSource; ask?: Question };
export type ResolveCtx = {
  details: ApplyDetails;
  resumePath: string | null;
  saved: SavedAnswer[];
  answers: Record<string, { value: string; source: 'asked' | 'essay' | 'essay-edited' } | { skip: true }>;
};

const OPTION_KINDS = new Set<Field['kind']>(['select', 'radio', 'checkbox']);
const name = (d: ApplyDetails) => (d.fullName ?? '').split(/\s+/);
// Profile rules match the whole label (lowercase, no punctuation; only the "(required)", "(optional)" and "(e.g. ...)"
// parentheticals dropped, since any other one may name someone else): a rule's value is sent unreviewed, so "Referrer
// email" or "Phone (emergency contact)" must miss and fall through to saved answers, the AI or a question.
const PROFILE: [RegExp, (d: ApplyDetails) => string | undefined][] = [
  [/^(full |legal |your )?name$/, (d) => d.fullName],
  [/^(legal |your )?(first|given) name$/, (d) => name(d)[0]],
  [/^(legal |your )?(last|family) name$|^surname$/, (d) => name(d).slice(1).join(' ')],
  [/^(your )?email( address)?$/, (d) => d.email],
  [/^(your )?(mobile |cell )?phone( number)?$/, (d) => d.phone],
  [/^(city|location|current location|city of residence)$/, (d) => d.city],
  [/^linkedin( profile| url| profile url)?$/, (d) => d.linkedin],
  [/^(website|portfolio|personal website|portfolio url)$/, (d) => d.website],
  [/^(are you )?(legally )?authori[sz]ed to work in (the )?(us|usa|united states( of america)?)$/, (d) => d.authorizedUs],
  [/^(will|do|would) you (now or in the future )?require (visa |employment )?sponsorship( for (an )?(employment )?visa( status)?)?( now or in the future)?$/, (d) => d.sponsorship],
  [/^(current )?employment status$|^are you currently employed$/, (d) => d.employment],
  [/^((your )?(earliest |available )?start date|when can you start|earliest (possible )?start)$/, (d) => d.earliestStart],
];
/** The detail a voluntary question is answered from; null: always asked. */
/** A label naming someone else's details, or work ones; tested on the raw label, without the "authorized to work" phrase. */
const NOT_YOURS = /referr|emergency|reference|employer|company|school|manager|extension|experience|office|relocat|hear about|\bwork\b/i;
/** A section or label about another person (C1): never filled from the profile or saved answers, never to the AI. */
const OTHERS = /\b(?:references?|referees?|emergency|next of kin|guarantors?|supervisors?|managers?|spouses?|parents?)\b/i;
const VOLUNTARY: [RegExp, 'gender' | 'race' | 'veteran' | 'disability' | null][] = [
  [/gender|\bsex\b/i, 'gender'],
  [/race|ethnic/i, 'race'],
  [/veteran/i, 'veteran'],
  [/disabilit/i, 'disability'],
  [/hispanic|latin[oax]|sexual orientation|lgbt|transgender|pronoun/i, null],
];
/** Profile details the AI may see: never the voluntary ones (I15). */
const CANDIDATE = ['fullName', 'email', 'phone', 'city', 'linkedin', 'website', 'earliestStart', 'authorizedUs', 'sponsorship', 'employment'] as const;

export const isVoluntary = (label: string): boolean => VOLUNTARY.some(([re]) => re.test(label));
export const isSalary = (label: string): boolean => /salary|compensation|pay expectation|desired pay/i.test(label);
export const isEssay = (f: Field): boolean =>
  f.kind === 'textarea' || (f.kind === 'text' && /why |cover letter|tell us|describe|\(\d+ words/i.test(f.label));

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const holds = (a: string[], b: string[]) => b.length > 0 && ` ${a.join(' ')} `.includes(` ${b.join(' ')} `);

/** Exact: case-insensitive trimmed equality. Loose: one holds the other's words in a row, or both start with the same word. */
export function matchOption(options: string[], want: string): { option: string; loose: boolean } | null {
  const w = want.trim().toLowerCase();
  const exact = options.find((o) => o.trim().toLowerCase() === w);
  if (exact !== undefined) return { option: exact, loose: false };
  // ponytail: whole-word containment or a shared first word; a wrong loose pick is marked `check` for review.
  // Upgrade path: score every option (word overlap) and refuse ties.
  const ww = words(want);
  const loose = options.find((o) => {
    const ow = words(o);
    return holds(ow, ww) || holds(ww, ow) || (ow.length > 0 && ow[0] === ww[0]);
  });
  return loose === undefined ? null : { option: loose, loose: true };
}

const actionOf = (f: Field): FillPlan['action'] => (f.kind === 'select' ? 'select' : OPTION_KINDS.has(f.kind) ? 'check' : 'fill');

/** A plan setting `want`; on an option field only an option of it (I10). Null when there is nothing to set. */
function put(f: Field, want: string | undefined, source: FieldSource): FillPlan | null {
  if (!want?.trim()) return null;
  if (!OPTION_KINDS.has(f.kind)) return { fieldId: f.id, action: 'fill', value: want, source };
  const m = matchOption(f.options, want);
  return m && { fieldId: f.id, action: actionOf(f), value: m.option, source: m.loose ? 'loose' : source };
}

const ask = (f: Field, reason: Question['reason'], context: string | null = null): FillPlan => ({
  fieldId: f.id,
  action: 'ask',
  ask: {
    fieldId: f.id,
    label: f.label,
    kind: reason === 'essay' ? 'essay' : OPTION_KINDS.has(f.kind) ? 'choice' : 'text',
    // The select's own placeholder is shown as its empty choice, never offered as an answer.
    options: f.options.filter((_, i) => f.placeholder === null || i !== f.options.indexOf(f.placeholder)),
    required: f.required,
    reason,
    context,
    draft: null,
    secret: isSecret(f),
    placeholder: f.placeholder,
  },
});
const skip = (f: Field): FillPlan => ({ fieldId: f.id, action: 'skip' });
/** An answer that is no option of the field: asked again for the reason it was asked; an optional field is left blank. */
const reask = (f: Field): FillPlan =>
  isVoluntary(f.label) ? ask(f, 'voluntary') : isSalary(f.label) ? ask(f, 'salary') : f.required ? ask(f, 'required') : skip(f);

function rule(f: Field, c: ResolveCtx): FillPlan | null {
  if (f.userValue) return { fieldId: f.id, action: 'keep', value: f.value, source: 'typed' };
  if (f.kind === 'file')
    return c.resumePath && /resume|\bcv\b/i.test(f.label) ? { fieldId: f.id, action: 'upload', value: c.resumePath, source: 'resume-file' } : skip(f);
  const a = c.answers[f.id];
  if (a) return 'skip' in a ? skip(f) : (put(f, a.value, a.source) ?? reask(f));
  if (OTHERS.test(`${f.section} ${f.label}`)) return f.required ? ask(f, 'required', f.section || null) : skip(f);
  const label = savedKey(f.label.replace(/\((optional|e\.?\s?g\b[^)]*)\)/gi, ''));
  const p = NOT_YOURS.test(f.label.replace(/authori[sz]ed to work/gi, '')) ? undefined : PROFILE.find(([re]) => re.test(label));
  const byProfile = p && put(f, p[1](c.details), 'profile');
  if (byProfile) return byProfile;
  const v = VOLUNTARY.find(([re]) => re.test(f.label));
  if (v) {
    // Voluntary answers are set only on an exact option match: a loose pick could state the opposite.
    const want = v[1] && c.details[v[1]];
    const m = want ? matchOption(f.options, want) : null;
    return m && !m.loose ? { fieldId: f.id, action: actionOf(f), value: m.option, source: 'profile' } : ask(f, 'voluntary');
  }
  const key = savedKey(f.label);
  const s = key ? c.saved.find((x) => x.key === key) : undefined;
  // A saved salary is the user's earlier answer to a question always asked: reviewed like one (`asked`).
  const bySaved = s && put(f, s.answer, isSalary(f.label) ? 'asked' : 'saved');
  if (bySaved) return bySaved;
  if (isSalary(f.label)) return ask(f, 'salary');
  if (isEssay(f)) return ask(f, 'essay');
  if (isSecret(f)) return f.required ? ask(f, 'required') : skip(f); // never to the AI map, never guessed
  return null;
}

export function resolveRules(fields: Field[], ctx: ResolveCtx): { plans: FillPlan[]; leftover: Field[] } {
  const plans: FillPlan[] = [];
  const leftover: Field[] = [];
  for (const f of fields) {
    const p = rule(f, ctx);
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

/** A run of 7+ digits once spaces, dashes and dots are gone: an account, card or ID number whatever its question says. */
const longNumber = (v: string) => /\d{7,}/.test(v.replace(/[\s.-]/g, ''));

/** The applyMap input apart from job and resume: no voluntary detail, field or saved answer (I15), no secret or long-number saved answer. */
export function mapPromptInput(
  leftover: Field[],
  details: ApplyDetails,
  saved: SavedAnswer[],
): Omit<Parameters<typeof prompts.applyMap>[0], 'job' | 'resume'> {
  return {
    fields: leftover
      .filter((f) => !isVoluntary(f.label))
      .map((f) => ({ id: f.id, label: f.label, type: f.kind, required: f.required, ...(f.options.length ? { options: f.options } : {}) })),
    candidate: Object.fromEntries(CANDIDATE.flatMap((k) => (details[k] ? [[k, details[k]]] : []))),
    saved: saved.filter((s) => !isVoluntary(s.question) && !isSecret({ name: null, attrs: '', label: s.question }) && !longNumber(s.answer)).map((s) => ({ q: s.question, a: s.answer })),
  };
}
