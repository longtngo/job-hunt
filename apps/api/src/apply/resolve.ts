// Resolving form values (design §4 step 4, I3, I5-I7, I10, I11, I14, I15): rules route by `classOf`. The user's own values are kept,
// then this run's answers (an essay the agent drafted is one); another person's section is asked or skipped; a label-only other person
// takes a word-for-word saved answer, else the AI (saved-only); profile rules; a voluntary field with a topic is set from the profile on an
// exact option, else left to the AI when its detail is known and it lists options, else asked; saved answers; pay with a saved answer
// that is no option is asked, with none goes to the AI; undrafted essays are asked. The rest goes to the AI, whose values land on options
// only, and whatever it does not know is asked (required) or skipped. A field aimed at an AI (a trap, or a question about
// your AI use) is checked before all of that and never answered by the app: asked, or (an optional trap) left alone.
import { type ApplyDetails, type ApplyMapOutput, asksAiUse, type FieldSource, placeOption, type prompts, type Question, type SavedAnswer, trapIn } from '@jh/shared';
import type { z } from 'zod';
import { type Field, isSecret, REQUIRED_MARK } from './extract';
import { longNumber, PHONE, savedKey } from './saved-answers';

export type FillPlan = { fieldId: string; action: 'fill' | 'select' | 'check' | 'upload' | 'keep' | 'skip' | 'ask'; value?: string; source?: FieldSource; /** The saved answer the value came from (word for word, or named by the AI), for its use count. */ savedId?: number; ask?: Question; /** Left alone, aimed at an AI: listed with what the page holds. */ aimed?: true };
export type ResolveCtx = {
  details: ApplyDetails;
  resumePath: string | null;
  saved: SavedAnswer[];
  answers: Record<string, { value: string; source: 'asked' | 'essay' | 'essay-edited' | 'drafted' } | { skip: true }>;
  /** The user has had Take control in this run. */
  controlled?: boolean;
  /** `aimText` of each field the model flagged as aimed at an AI. */
  flagged?: ReadonlySet<string>;
};

const OPTION_KINDS = new Set<Field['kind']>(['select', 'radio', 'checkbox', 'buttons']);
/** A field answered with one of its options: an option kind, or a combobox whose options the runner listed (a react-select box). */
const listed = (f: Field): boolean => OPTION_KINDS.has(f.kind) || (f.kind === 'combobox' && f.options.length > 0);
const name = (d: ApplyDetails) => (d.fullName ?? '').split(/\s+/);
// Profile rules match the whole label (lowercase, no punctuation; only the "(required)", "(optional)" and "(e.g. ...)"
// parentheticals dropped, since any other one may name someone else): a rule's value is sent unreviewed, so "Referrer
// email" or "Phone (emergency contact)" must miss and fall through to saved answers, the AI or a question.
/** The one profile rule whose value is a place, which a list may write its own way. */
const PLACE = /^(city|location|current location|city of residence)$/;
const PROFILE: [RegExp, (d: ApplyDetails) => string | undefined][] = [
  [/^(full |legal |your )?name$/, (d) => d.fullName],
  [/^(legal |your )?(name )?(first|given) names?$/, (d) => name(d)[0]],
  [/^(legal |your )?(name )?(last|family) names?$|^surname$/, (d) => name(d).slice(1).join(' ')],
  [/^(your )?email( address)?$/, (d) => d.email],
  [PHONE, (d) => d.phone],
  [PLACE, (d) => d.city],
  [/^linkedin( profile| url| profile url)?$/, (d) => d.linkedin],
  [/^(website|portfolio|personal website|portfolio url)$/, (d) => d.website],
  [/^(are you )?(legally )?(currently )?authori[sz]ed to work in (the )?(us|usa|united states( of america)?)$/, (d) => d.authorizedUs],
  [/^(will|do|would) you (now or in the future )?require (visa |employment )?sponsorship( for (an )?(employment )?visa( status)?)?( now or in the future)?$/, (d) => d.sponsorship],
  [/^(current )?employment status$|^are you currently employed$/, (d) => d.employment],
  [/^((your )?(earliest |available )?start date|when can you start|earliest (possible )?start)$/, (d) => d.earliestStart],
];
/** A label naming someone else's details, or work ones; tested on the raw label, without the "authorized to work" phrase. */
const NOT_YOURS = /referr|emergency|reference|employer|company|school|manager|extension|experience|office|relocat|hear about|\bwork\b/i;
/** A section or label about another person (C1). A section never reaches the profile, saved answers or the AI; a label alone goes to saved answers and the AI (saved-only), never the profile. */
const OTHERS = /\b(?:references?|referees?|emergency|next of kin|guarantors?|supervisors?|managers?|spouses?|parents?|partners?|child(?:ren)?|dependents?(?!\s+(?:up)?on\b)|co-applicants?|household|family members?|beneficiar(?:y|ies))\b/i;
/** The detail a voluntary question is answered from; null: always asked. */
type Topic = 'gender' | 'race' | 'veteran' | 'disability';
const VOLUNTARY: [RegExp, Topic | null][] = [
  [/\b(?:genders?|sex)\b/i, 'gender'],
  [/\b(?:races?|ethnic(?:ity)?)\b/i, 'race'],
  [/\bveterans?\b/i, 'veteran'],
  [/\b(?:disabilit(?:y|ies)|disabled(?![\s-]*veterans?\b)|handicap(?:s|ped|ping)?)\b/i, 'disability'],
  [/\b(?:hispanic|latin[oax]s?|sexual orientation|lgbt|transgender|pronouns?)/i, null],
];
/** Profile details the AI may see: never the voluntary ones (I15). */
const CANDIDATE = ['fullName', 'email', 'phone', 'city', 'linkedin', 'website', 'earliestStart', 'authorizedUs', 'sponsorship', 'employment'] as const;

// The end of an asked phrase, so "impairment testing experience" or "member of the reserve study committee" miss.
const END = String.raw`(?=\s*(?:[?,.;:/*(!]|\s[-–—]\s|or\b|and\b|in\b|that\b|which\b|before\b|including\b|at\b|for\b|during\b|within\b|since\b|as\b|of\b|$))`;
// The service a self-ID question names; the served and member-of phrases share it.
const SERVICE = String.raw`(?:armed forces|military|active duty(?: military)?|(?:army |air )?national guard|reserves?|army|navy|air force|marine corps|marines|coast guard|space force)`;
const phrase = (src: string) => new RegExp(src, 'im');
/** Self-ID asked by another name or by value: always asked, never a profile key or a counted topic. */
const ASK_ONLY: RegExp[] = [
  phrase(String.raw`\b(?:do|did|have) you (?:ever )?(?:have |had )?(?:an? |any )?(?:form of )?(?:disablement|impairments?|(?:chronic|long-term) (?:health |medical )?conditions?|medical conditions?)` + END),
  phrase(String.raw`\bare you (?:neurodivergent|neurodiverse|differently[- ]abled)\b`),
  phrase(String.raw`\b(?:are you|identify as) (?:an? )?(?:man|woman|male|female|asian|black|white|caucasian|african[- ]american|native[- ]american|american indian|alaska native|pacific islander|native hawaiian)(?:[ -]american| woman| man| male| female)?` + END),
  phrase(String.raw`\b(?:have|did|do|are) you (?:ever |currently |previously |formerly )?serv(?:e|ed|ing) (?:in|on|with) (?:the )?(?:u\.? ?s\.? |united states )?${SERVICE}(?: of the united states| reserves?)?` + END),
  phrase(String.raw`\bare you (?:currently )?(?:an? )?(?:current or former |former |current )?members? of the (?:u\.? ?s\.? |united states )?${SERVICE}(?: of the united states| reserves?)?` + END),
  phrase(String.raw`\bare you (?:currently )?(?:on|serving on) active duty` + END),
];
const MALE = /^(?:(?:cis|trans)(?:gender)?[ -]?)?(?:male|man|men)(?: \([^)\n]*\)| [-–—] [^\n]*)?\.?$/im;
const FEMALE = /^(?:(?:cis|trans)(?:gender)?[ -]?)?(?:female|woman|women)(?: \([^)\n]*\)| [-–—] [^\n]*)?\.?$/im;
/** A gender list by value: whole option lines, joined by `texts`. */
const genderList = (t: string) => MALE.test(t) && FEMALE.test(t);

export const isVoluntary = (label: string): boolean => VOLUNTARY.some(([re]) => re.test(label)) || ASK_ONLY.some((re) => re.test(label)) || genderList(label);
/** Every text the page gave the field (label, id, placeholder, aria-label, title, nearby text), for the voluntary words. */
const ownTexts = (f: Pick<Field, 'label' | 'attrs'>): string => `${f.label}\n${f.attrs}`;
/** The same, plus the option texts of a field answered from its options (`listed`): a question whose options name a voluntary topic is voluntary whatever it is titled. */
const texts = (f: Field): string => (listed(f) ? `${ownTexts(f)}\n${f.options.join('\n')}` : ownTexts(f));
const RESUME = /resume|\bcv\b|curriculum/i;
/** Another document, whatever the section says. */
const OTHER_DOC = /cover|portfolio|transcript|sample|certificate|reference|photo|\bid\b/i;
/** A file field for the resume: its own label says resume, CV or curriculum; else its section or nearby text does and its label names no other document. */
const isResume = (f: Field): boolean => RESUME.test(f.label) || (RESUME.test(`${f.section} ${f.attrs}`) && !OTHER_DOC.test(`${f.label} ${f.section} ${f.attrs}`));
/** The one file field of the page that gets the resume: the first whose label names it and asks nothing about AI, then one asking about AI
 * that is not another document, then the first whose label names it, else the first that can take it. */
export const resumeSlot = (fields: Field[], resumePath: string | null): string | undefined => {
  const slots = resumePath ? fields.filter((f) => f.kind === 'file' && !f.userValue && isResume(f) && aimOf(f) !== 'trap') : [];
  const named = (f: Field) => RESUME.test(f.label);
  const best = slots.find((f) => named(f) && !aimOf(f)) ?? slots.find((f) => aimOf(f) && !OTHER_DOC.test(f.label));
  return (best ?? slots.find(named) ?? slots[0])?.id;
};
/** A label without its trailing required mark ("*", "✱", "(required)"): what a review or record shows. */
export const unmarked = (label: string): string => label.replace(REQUIRED_MARK, '');
export const isSalary = (label: string): boolean => /salary|compensation|pay expectation|desired pay/i.test(label);
export const isEssay = (f: Field): boolean =>
  f.kind === 'textarea' || (f.kind === 'text' && /why |cover letter|tell us|describe|\(\d+ words/i.test(f.label));

type FieldClass = 'secret' | 'section-other' | `other:${string}` | 'pay' | `voluntary:${Topic}` | 'voluntary' | 'plain';
/** The first OTHERS word of a label, lowercased, one trailing "s" dropped ("Your managers" is "manager"). */
const relationOf = (label: string): string | null => label.match(OTHERS)?.[0].toLowerCase().replace(/s$/, '') ?? null;
const GENDER = /\b(?:man|woman|male|female|non-?binary)\b/i;
const RACE = /\b(?:asian|black|african|white|caucasian|hispanic|latin[oax]?|native|american indian|alaska|pacific islander|hawaiian|two or more|multiracial)\b/i;
/** A closed allow-list: the whole normalized label must be one of these self-identification questions; its topic comes from the pattern. */
const ASKED: [RegExp, Topic][] = [
  [/^(?:(?:what is|how would you describe) )?(?:your )?(?:gender|sex)(?: identity)?$/, 'gender'],
  [/^(?:(?:what is|how would you describe) )?(?:your )?(?:race|ethnicity|race\/ethnicity|race and ethnicity|race identity|racial\/ethnic background)$/, 'race'],
  [/^which (?:race|races|ethnicity|ethnicityies|ethnicities)(?: or ethnicities)? do you identify with$/, 'race'],
  [/^(?:veteran status|protected veteran status|are you a (?:protected )?veteran|are you a veteran or active member of the (?:united states|us|u s) armed forces)$/, 'veteran'],
  [/^(?:disability|disability status|do you have a disability|do you have a disability or chronic condition(?: (?:physical visual auditory cognitive mental emotional or other )?that substantially limits one or more of your major life activities including mobility communication(?: seeing hearing speaking)? and learning)?)$/, 'disability'],
];
/** Lowercase, "/" unspaced, no other punctuation, single spaces; then only the known trailing phrases ("select all that apply", "optional") dropped: the whole rest must match. */
const normLabel = (l: string): string =>
  l.toLowerCase().replace(/\s*\/\s*/g, '/').replace(/[^\p{L}\p{N}/\s]/gu, '').replace(/\s+/g, ' ').trim().replace(/(?: (?:please )?(?:select|mark|check) all that apply| optional)+$/, '');
const YES_NO = (o: string[]) => o.some((x) => /^yes\b/i.test(x.trim())) && o.some((x) => /^no\b/i.test(x.trim()));
/** The options read as the topic's own list: a gender term; two distinct race terms (latino is hispanic, so a Hispanic-only list is the always-ask question); for veteran an option naming it or a Yes/No form; for disability only an option naming it (a Yes/No disability question may ask about accommodation). */
const SELF_ID: Record<Topic, (o: string[]) => boolean> = {
  gender: (o) => o.some((x) => GENDER.test(x)),
  race: (o) => new Set(o.flatMap((x) => { const m = x.match(RACE)?.[0].toLowerCase(); return m ? [/^latin/.test(m) ? 'hispanic' : m] : []; })).size >= 2,
  veteran: (o) => o.some((x) => /\bveteran/i.test(x)) || YES_NO(o),
  disability: (o) => o.some((x) => /\bdisabilit/i.test(x)),
};
/** An accommodation or job-function question: never self-identification. */
const ACCOMMODATION = /accommodat|essential function/i;
/** Accommodation or job-function wording in the label, attrs, section or any option. */
const accommodation = (f: { label: string; attrs: string; section?: string; options?: string[] }): boolean => ACCOMMODATION.test([f.label, f.attrs, f.section ?? '', ...(f.options ?? [])].join(' '));
/** The profile detail a voluntary question asks for, or null: the label is on the allow-list, no always-ask word is in the label or attrs, and the options (when given; a saved question has none) are that topic's list. */
export function topicOf(f: Pick<Field, 'label' | 'attrs'> & { options?: string[]; section?: string }): Topic | null {
  if (accommodation(f)) return null;
  if (VOLUNTARY.some(([re, tp]) => !tp && re.test(`${f.label} ${f.attrs}`))) return null;
  const t = ASKED.find(([re]) => re.test(normLabel(f.label)))?.[1] ?? null;
  return t && f.options && !SELF_ID[t](f.options) ? null : t;
}
/** One precedence for a form field or a saved question: secret > section-other > other(relation) > pay > voluntary(topic) > plain. */
export function classOf(f: Pick<Field, 'label' | 'name' | 'attrs' | 'section'> & { options?: string[] }): FieldClass {
  if (isSecret(f)) return 'secret';
  if (OTHERS.test(f.section)) return 'section-other';
  const rel = relationOf(f.label);
  if (rel) return `other:${rel}`;
  if (isSalary(f.label)) return 'pay';
  const t = topicOf(f);
  return t ? `voluntary:${t}` : isVoluntary(ownTexts(f)) ? 'voluntary' : 'plain';
}

/** `voluntary:<t>` -> t, else null. */
const topicIn = (c: FieldClass): Topic | null => (c.startsWith('voluntary:') ? (c.slice(10) as Topic) : null);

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
function put(f: Field, want: string | undefined, source: FieldSource, savedId?: number): FillPlan | null {
  if (!want?.trim()) return null;
  const id = savedId === undefined ? {} : { savedId };
  if (!listed(f)) return { fieldId: f.id, action: 'fill', value: want, source, ...id };
  const m = matchOption(f.options, want);
  return m && !m.loose ? { fieldId: f.id, action: actionOf(f), value: m.option, source, ...id } : null;
}

/** The texts the detector reads, and the model's flag is kept under: the label and the options. */
export const aimText = (f: Pick<Field, 'label' | 'options'>): string => [f.label, ...f.options].join('\n');
export type Aim = NonNullable<Question['aim']>;
export const aimOf = (f: Pick<Field, 'label' | 'options'>, flagged?: ReadonlySet<string>): Aim | null => {
  const t = aimText(f);
  return trapIn(t) ? 'trap' : asksAiUse(t) ? 'ai-use' : flagged?.has(t) ? 'trap' : null;
};
/** What the page would send for a field, as read: the chosen options minus the placeholder, else the form value. */
export const sends = (f: Field): string => f.chosen?.filter((c) => c !== '' && c !== f.placeholder).join(', ') ?? f.formValue;
/** A filled value that is the user's. Never on a field aimed at an AI: the page fills those itself, and nobody tracks who typed. */
export const theirs = (f: Field, flagged?: ReadonlySet<string>): boolean => f.userValue && (f.kind === 'file' || !aimOf(f, flagged));

export const ask = (f: Field, reason: Question['reason'], context: string | null = null, aim?: Aim): FillPlan => ({
  fieldId: f.id,
  action: 'ask',
  ask: {
    fieldId: f.id,
    label: f.label,
    // A textarea aimed at an AI gets the multi-line box, with no draft.
    kind: reason === 'essay' || (aim && f.kind === 'textarea') ? 'essay' : listed(f) ? 'choice' : 'text',
    // The select's own placeholder is shown as its empty choice, never offered as an answer.
    options: f.options.filter((_, i) => f.placeholder === null || i !== f.options.indexOf(f.placeholder)),
    required: f.required,
    reason,
    context: context ?? (OTHERS.test(f.section) ? f.section : null),
    draft: null,
    rememberable: !aim && reason !== 'voluntary' && !isVoluntary(texts(f)) && !isSecret(f) && !OTHERS.test(f.section), // an other person's answer would later read as the user's own
    placeholder: f.placeholder,
    lookups: 0,
    folders: [],
    ...(aim && { aim }),
  },
});
const skip = (f: Field): FillPlan => ({ fieldId: f.id, action: 'skip' });
const leftAimed = (f: Field, aim: Aim): FillPlan => ({ ...skip(f), aimed: true, source: aim === 'trap' ? 'aimed' : 'left-blank' });
/** A field aimed at an AI with no answer from the user: an optional trap is left alone, anything else is asked. */
const aimed = (f: Field, aim: Aim): FillPlan => (aim === 'trap' && !f.required ? leftAimed(f, aim) : ask(f, 'required', null, aim));
/** An answer that is no option of the field: asked again for the reason it was asked; an optional field is left blank. */
const reask = (f: Field): FillPlan =>
  isVoluntary(texts(f)) ? ask(f, 'voluntary') : isSalary(f.label) ? ask(f, 'salary') : f.required ? ask(f, 'required') : skip(f);

function rule(f: Field, c: ResolveCtx, resumeId?: string): FillPlan | null {
  if (theirs(f, c.flagged)) return { fieldId: f.id, action: 'keep', value: f.value, source: 'typed' };
  // A file field that addresses an AI is left empty and listed; a required one then stops the run as any file we cannot attach.
  if (f.kind === 'file' && aimOf(f) === 'trap') return leftAimed(f, 'trap');
  if (f.kind === 'file')
    return c.resumePath && f.id === resumeId ? { fieldId: f.id, action: 'upload', value: c.resumePath, source: 'resume-file' } : skip(f);
  const a = c.answers[f.id];
  const aim = aimOf(f, c.flagged);
  if (aim) {
    // A value that is not the user's card answer stays and is listed: a trap always, an AI-use question once they have had control.
    const mine = a && !('skip' in a);
    if (sends(f) && (c.controlled ? !mine || f.userValue : !mine && aim === 'trap')) return leftAimed(f, aim);
    if (!a) return aimed(f, aim);
    return 'skip' in a ? leftAimed(f, aim) : (put(f, a.value, a.source) ?? ask(f, 'required', null, aim));
  }
  if (a) return 'skip' in a ? skip(f) : (put(f, a.value, a.source) ?? reask(f));
  const cls = classOf(f);
  // Someone else's details by section, or a secret label naming someone else: asked (required) or skipped; never saved answers or the AI.
  if (cls === 'section-other' || (cls === 'secret' && (OTHERS.test(f.section) || relationOf(f.label)))) {
    if (!f.required) return skip(f);
    return ask(f, 'required', f.section || null);
  }
  const key = savedKey(f.label);
  // Named in the label only: a word-for-word non-secret saved answer, else the main AI call, saved-only (never the profile).
  if (cls.startsWith('other:')) {
    const s0 = key ? c.saved.find((x) => x.key === key && !x.secret) : undefined;
    return (s0 && put(f, s0.answer, 'saved', s0.id)) || null;
  }
  const label = savedKey(f.label.replace(/\((optional|e\.?\s?g\b[^)]*)\)/gi, '')).replace(/\./g, ''); // "U.S." is "us" to the profile rules
  const p = NOT_YOURS.test(f.label.replace(/authori[sz]ed to work/gi, '')) ? undefined : PROFILE.find(([re]) => re.test(label));
  const byProfile = p && (put(f, p[1](c.details), 'profile') ?? (p[0] === PLACE ? put(f, placeOption(f.options, p[1](c.details) ?? '') ?? undefined, 'profile') : null));
  if (byProfile) return byProfile;
  // The class picks the detail (label first); option texts alone only make a field voluntary, so it is always asked.
  if (isVoluntary(texts(f))) {
    // The label's topic word picks the profile key (the nearby texts' only when the label names no topic word, gender or race value), set only on an exact option match (a loose pick could state the opposite); a Yes/No button pair never, its options could state the opposite of the question; never an accommodation question (label, attrs, section or an option) or a text naming two topics (the label, or the nearby text when the label names none; one profile detail answers only one of them), and a disability detail only when an option names disability (a bare Yes/No set may ask about accommodation).
    const named = VOLUNTARY.some(([re]) => re.test(f.label)) || GENDER.test(f.label) || RACE.test(f.label) ? f.label : ownTexts(f);
    const own = VOLUNTARY.find(([re]) => re.test(named));
    const exact = own?.[1] && c.details[own[1]] ? matchOption(f.options, c.details[own[1]]!) : null;
    if (exact && !exact.loose && f.kind !== 'buttons' && !accommodation(f) && VOLUNTARY.filter(([re, t]) => t && re.test(named)).length < 2 && (own![1] !== 'disability' || SELF_ID.disability(f.options))) return { fieldId: f.id, action: actionOf(f), value: exact.option, source: 'profile' };
    // A self-identification list (see topicOf) with a known detail and no word-for-word option: the voluntary AI call maps it, reviewed as a check.
    const topic = topicIn(cls);
    return topic && c.details[topic] && listed(f) ? null : ask(f, 'voluntary');
  }
  const s = key ? c.saved.find((x) => x.key === key) : undefined;
  // A saved salary is the user's earlier answer to a question always asked: reviewed like one (`asked`).
  const bySaved = s && put(f, s.answer, isSalary(f.label) ? 'asked' : 'saved', s.id);
  if (bySaved) return bySaved;
  // Pay with no word-for-word saved answer: the main AI call, saved-only.
  if (isSalary(f.label)) return cls === 'pay' && !s ? null : ask(f, 'salary', s ? `Your saved answer: ${s.answer}` : null); // a saved answer that is no option is shown, not lost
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

export type MapOut = z.infer<typeof ApplyMapOutput>;
export type MapIn = Omit<Parameters<typeof prompts.applyMap>[0], 'job' | 'resume'>;

/** The AI's values for the leftover fields; `ai` null (error, timeout) leaves every field unknown. `sent` is the saved list the main call carried: the AI names an entry of it by index. */
export function applyAi(fields: Field[], ai: MapOut | null, sent: readonly SavedAnswer[] = []): FillPlan[] {
  return fields.map((f) => {
    const cls = classOf(f);
    const a = ai?.fields.find((x) => x.id === f.id);
    const other = cls === 'section-other' || cls.startsWith('other:');
    const unknown = cls === 'pay' ? ask(f, 'salary') : cls.startsWith('voluntary') ? ask(f, 'voluntary') : f.required ? ask(f, 'required', other ? f.section || null : null) : skip(f);
    if (cls === 'pay' || cls.startsWith('other:')) {
      // The AI names an entry of the sent list by index; a negative, out-of-range or fractional one indexes nothing (undefined). The entry must be of the field's own class, so no profile value or other person's answer fills it.
      const i = a?.saved;
      const s = typeof i === 'number' ? sent[i] : undefined; // ponytail: array indexing refuses -1, 1.5 and past-the-end itself; no explicit range check. Upgrade: Number.isInteger if sent ever becomes a Map or object.
      return (s && classOf({ label: s.question, name: null, attrs: '', section: '' }) === cls && put(f, s.answer, 'guess', s.id)) || unknown;
    }
    if (topicIn(cls)) {
      // A voluntary value is kept only as an exact option the AI took from the profile.
      const m = a && a.value !== null && a.basis === 'profile' && listed(f) ? matchOption(f.options, a.value) : null;
      return m && !m.loose ? { fieldId: f.id, action: actionOf(f), value: m.option, source: 'guess' } : unknown;
    }
    if (cls !== 'plain') return unknown; // secret, section-other, bare voluntary: never an AI value
    if (a?.aimedAtAi) return aimed(f, 'trap'); // the model's second opinion: its value is dropped
    return (a && a.value !== null && a.basis !== 'unknown' && put(f, a.value, 'guess')) || unknown;
  });
}

/** The two applyMap inputs apart from job and resume. Main: pay, other-person and plain fields, the profile and the saved answers sent (no voluntary, secret or long-number one). Voluntary: the topic fields with a known detail, each with its own detail, and nothing else (I15). A field in neither is asked or skipped. */
export function mapInputs(leftover: Field[], details: ApplyDetails, saved: SavedAnswer[]): { main: MapIn; mainFields: Field[]; vol: MapIn | null; volFields: Field[]; sent: SavedAnswer[] } {
  const fieldIn = (f: Field) => ({ id: f.id, label: f.label, type: f.kind, required: f.required, ...(f.options.length ? { options: f.options } : {}) });
  const sent = saved.filter((s) => !isVoluntary(s.question) && !aimOf({ label: s.question, options: [] }) && !isSecret({ name: null, attrs: '', label: s.question }) && !longNumber(s.answer));
  // Allow-lists: any other class (secret, section-other, bare voluntary) stays out of both calls.
  const mainFields = leftover.filter((f) => {
    const c = classOf(f);
    return c === 'pay' || c.startsWith('other:') || (c === 'plain' && !isVoluntary(texts(f)));
  });
  const volFields = leftover.filter((f) => {
    const t = topicIn(classOf(f));
    return t && listed(f) && details[t];
  });
  return {
    main: { fields: mainFields.map(fieldIn), candidate: Object.fromEntries(CANDIDATE.flatMap((k) => (details[k] ? [[k, details[k]]] : []))), saved: sent.map((s) => ({ q: s.question, a: s.answer })) },
    mainFields,
    vol: volFields.length ? { fields: volFields.map((f) => ({ ...fieldIn(f), detail: details[topicIn(classOf(f))!]! })), candidate: {}, saved: [] } : null,
    volFields,
    sent,
  };
}
