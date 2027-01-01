// Resolving form values (design §4 step 4, I3, I5-I7, I10, I11, I14, I15): rules route by `classOf`. The user's own values are kept,
// then this run's answers (an essay the agent drafted is one); what `gate` holds (consent, signature, only the user's) is never guessed;
// another person's section is asked or skipped; a label-only other person takes a word-for-word saved answer, else is asked;
// a plain text or date box whose whole label asks for today gets today in the format it asks for (291), never the AI and never a saved answer; profile rules; a voluntary field with a topic is set from the profile on an
// exact option, else left to the AI when its detail is known and it lists options, else asked (with the fill switch on, a
// one-topic self-identification question is answered from that saved answer, see `selfIdRead`; any other keeps the exact option
// only, and not on a secret, sex at birth, trans, two topics or a one-race list); saved answers; pay with no saved answer that
// fits is asked; undrafted essays are asked. The rest goes to the AI, whose values land on options
// only, and whatever it does not know is asked (required) or skipped. A field aimed at an AI (a trap, or a question about
// your AI use) is checked before all of that and never answered by the app: asked, or (an optional trap) left alone.
import { ApplyDetails, type ApplyMapOutput, asksAiUse, countryOption, dialOption, type FieldSource, isUsPlace, localDay, placeOption, type prompts, type Question, type SavedAnswer, trapIn } from '@jh/shared';
import type { z } from 'zod';
import { type Field, isSecret, REQUIRED_MARK } from './extract';
import { AGE_ELIGIBILITY, clean, gate, isCut, isPay, loneBox, seriousTopics } from './held';
import { longNumber, PHONE, savedKey } from './saved-answers';

export type FillPlan = { fieldId: string; action: 'fill' | 'select' | 'check' | 'upload' | 'keep' | 'skip' | 'ask'; value?: string; source?: FieldSource; /** The saved answer the value came from (word for word, or named by the AI), for its use count. */ savedId?: number; ask?: Question; /** Left alone, aimed at an AI: listed with what the page holds. */ aimed?: true; quote?: string; guess?: true };
export type ResolveCtx = {
  details: ApplyDetails;
  resumeName: string | null;
  saved: SavedAnswer[];
  answers: Record<string, { value: string; source: 'asked' | 'essay' | 'essay-edited' | 'drafted' } | { skip: true }>;
  /** The user has had Take control in this run. */
  controlled?: boolean;
  /** `aimText` of each field the model flagged as aimed at an AI. */
  flagged?: ReadonlySet<string>;
  /** Today's calendar day as `YYYY-MM-DD`, read by the caller from its own clock (`localDay(new Date(now()))`). Unset: today in this process's timezone. */
  today?: string;
};

const OPTION_KINDS = new Set<Field['kind']>(['select', 'radio', 'checkbox', 'buttons']);
/** A field answered with one of its options: an option kind, or a combobox whose options the runner listed (a react-select box). */
export const listed = (f: Field): boolean => OPTION_KINDS.has(f.kind) || (f.kind === 'combobox' && f.options.length > 0);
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
/** A section or label about another person (C1). A section never reaches the profile, saved answers or the AI; a label alone takes a word-for-word saved answer or is asked, never the profile or the AI. */
const OTHERS = /\b(?:references?|referees?|emergency|next of kin|guarantors?|supervisors?|managers?|spouses?|parents?|partners?|child(?:ren)?|dependents?(?!\s+(?:up)?on\b)|co-applicants?|household|family members?|beneficiar(?:y|ies))\b/i;
/** The detail a voluntary question is answered from; null: always asked. */
type Topic = 'gender' | 'race' | 'veteran' | 'disability';
const VOLUNTARY: [RegExp, Topic | null][] = [
  [/\b(?:genders?|sex)\b/i, 'gender'],
  [/\b(?:races?|ethnic(?:ity|ities)?|racial (?:background|identity|group|origin))\b/i, 'race'],
  [/\bveterans?\b/i, 'veteran'],
  [/\b(?:disabilit(?:y|ies)|disabled(?![\s-]*veterans?\b)|handicap(?:s|ped|ping)?)\b/i, 'disability'],
  [/\b(?:hispanic|latin[oax]s?|sexual orientation|lgbt|transgender|pronouns?)/i, null],
];
/** Profile details the AI may see: never the voluntary ones (I15). */
export const CANDIDATE = ['fullName', 'email', 'phone', 'city', 'linkedin', 'website', 'earliestStart', 'authorizedUs', 'sponsorship', 'employment'] as const;

// The end of an asked phrase, so "impairment testing experience" or "member of the reserve study committee" miss.
const END = String.raw`(?=\s*(?:[?,.;:/*(!]|\s[-–—]\s|or\b|and\b|in\b|that\b|which\b|before\b|including\b|at\b|for\b|during\b|within\b|since\b|as\b|of\b|$))`;
// The service a self-ID question names; the served and member-of phrases share it.
const SERVICE = String.raw`(?:armed forces|military|active duty(?: military)?|(?:army |air )?national guard|reserves?|army|navy|air force|marine corps|marines|coast guard|space force)`;
const phrase = (src: string) => new RegExp(src, 'im');
/** The race values a question may ask about by name. */
const RACE_ASKED = String.raw`asian|black|white|caucasian|african[- ]american|native[- ]american|american indian|alaska native|pacific islander|native hawaiian`;
/** Self-ID asked by another name or by value: always asked, never a profile key or a counted topic. */
const ASK_ONLY: RegExp[] = [
  phrase(String.raw`\b(?:do|did|have) you (?:ever )?(?:have |had )?(?:an? |any )?(?:form of )?(?:disablement|impairments?|(?:chronic|long-term) (?:health |medical )?conditions?|medical conditions?)` + END),
  phrase(String.raw`\b(?:do|did|have) you (?:ever )?(?:have |had )?(?:an? |any )?(?:(?:physical|mental|or) )*conditions? (?:that|which) (?:substantially )?limits? [\w ]{0,30}?major life activit(?:y|ies)\b`),
  phrase(String.raw`\bare you (?:neurodivergent|neurodiverse|differently[- ]abled)\b`),
  phrase(String.raw`\b(?:are you|identify as) (?:an? )?(?:man|woman|male|female|${RACE_ASKED})(?:[ -]american| woman| man| male| female)?` + END),
  phrase(String.raw`\b(?:have|did|do|are) you (?:ever |currently |previously |formerly )?serv(?:e|ed|ing) (?:in|on|with) (?:the )?(?:u\.? ?s\.? |united states )?${SERVICE}(?: of the united states| reserves?)?` + END),
  phrase(String.raw`\bare you (?:currently )?(?:an? )?(?:current or former |former |current )?members? of the (?:u\.? ?s\.? |united states )?${SERVICE}(?: of the united states| reserves?)?` + END),
  phrase(String.raw`\bare you (?:currently )?(?:on|serving on) active duty` + END),
];
const MALE = /^(?:(?:cis|trans)(?:gender)?[ -]?)?(?:male|man|men)(?: \([^)\n]*\)| [-–—] [^\n]*)?\.?$/im;
const FEMALE = /^(?:(?:cis|trans)(?:gender)?[ -]?)?(?:female|woman|women)(?: \([^)\n]*\)| [-–—] [^\n]*)?\.?$/im;
/** A gender list by value: whole option lines, joined by `texts`. */
const genderList = (t: string) => MALE.test(t) && FEMALE.test(t);

/** Personal questions beyond the self-ID topics, one list for the runner and the extension. Birth dates are not here: isSecret already takes "birth". Each text is one line, so ^ and $ are the start and end of one of them. */
const PERSONAL = phrase([
  String.raw`\bhow old are you\b|\b(?:your|current) age\b|\bage (?:range|group|bracket)\b|^age(?=\s*(?:$|[*:?(]))|\byears of age\b|\bare you \d+ years old\b`,
  String.raw`\b(?:marital|civil partnership)(?: or civil partnership)? status\b|\brelationship status\b|\bare you (?:currently )?married\b`,
  String.raw`\b(?:your|what) religion\b|^religions?\b|\breligious (?:beliefs?|affiliations?|background|preference|observances?)\b`,
  String.raw`\bpregnant\b|^pregnancy\b|\b(?:your pregnancy|pregnancy status)\b`,
  String.raw`\b(?:your|current) nationalit(?:y|ies)\b|^nationalit(?:y|ies)\b`,
  // "How do you identify with our mission?" asks nothing personal. Only these work phrases are ordinary: any other ending is asked.
  // Their spaces never cross a line: the next line is another text of the field (`leftWhy` joins them).
  String.raw`\bhow do you (?:self[- ])?identify\b(?!` + [
    String.raw`[^\S\n]+with[^\S\n]+(?:(?:our|this)(?:[^\S\n]+(?:company|team)(?:['’]s)?)?|the[^\S\n]+(?:company|team)(?:['’]s)?)[^\S\n]+(?:mission|values?|vision|brand|product|role|position)(?=[^\S\n]*(?:$|[?.!,:]))`,
    String.raw`[^\S\n]+(?:(?:a|an|the)[^\S\n]+)?(?:(?:good|great|strong|right|best|potential|key)[^\S\n]+)?(?:candidates?|risks?|problems?|issues?|opportunities|customers?|clients?|needs?|tasks?|priorities|trends?|gaps?|bugs?|areas?|requirements?|stakeholders?|root causes?)\b`,
    String.raw`[^\S\n]+which[^\S\n]+(?:tasks?|priorities|risks?|issues?|problems?|bugs?|features?)\b`,
    String.raw`[^\S\n]+as[^\S\n]+an?[^\S\n]+team\b|[^\S\n]+yourself[^\S\n]+as[^\S\n]+an?[^\S\n]+(?:leader|team|manager|professional)\b`,
  ].join('|') + ')',
  String.raw`\bdo you have (?:a |an |any )?(?:(?:long[- ]term|long[- ]standing|chronic|mental|physical|serious|underlying) )*(?:(?:health|medical) (?:conditions?|problems?|issues?)|illness(?:es)?)(?=\s*(?:$|[?*.:(,]|(?:or|that|which)\b))`,
  String.raw`\b(?:are you|(?:do you )?identify as|consider yourself) (?:an? )?(?:(?:trans|queer)(?=\s*(?:$|[?*.:(,]|(?:or|person|man|woman)\b))|(?:person|woman|man) of colou?r\b)`,
  String.raw`\b(?:are you|(?:do you )?identify as|consider yourself) (?:an? )?(?:non[- ]?binary|gender[- ]?queer|gender[- ]?non[- ]?conforming)(?=\s*(?:$|[?*.:(,/]|(?:and|or|person)\b))`,
  String.raw`^(?:person|woman|man|people) of colou?r(?=\s*(?:$|[*:?(]))`,
  String.raw`^(?:your )?(?:political (?:party|affiliations?|opinions?|views|beliefs)|(?:trade|labou?r) union)(?: (?:affiliation|membership|member))?(?=\s*(?:$|[*:?(]))`,
  String.raw`\b(?:your|which) (?:political (?:party|affiliation|opinions?|views|beliefs)|(?:trade|labou?r) union membership)\b`,
  String.raw`\bmember of (?:a|any) (?:political party|(?:trade |labou?r )?union)\b|\bare you an? (?:trade |labou?r )?union member\b`,
  String.raw`\bdo you have (?:any )?(?:children|kids)(?=\s*(?:$|[?*.:(]|under\b|at home\b))`,
  String.raw`\bhow many (?:children|kids) do you have\b`,
  String.raw`^(?:your )?(?:number|ages?) of (?:your )?(?:children|kids)\b`,
  String.raw`\b(?:sexuality|sexual identity|latine|spanish origin)\b`,
  String.raw`\b(?:are you|identify as) (?:an? )?(?:transgender|queer|gay|lesbian|bisexual|heterosexual)\b`,
].join('|'));
/** The race terms the lines name, one per line; latino is hispanic. */
const raceTerms = (lines: string[]): Set<string> =>
  new Set(lines.flatMap((x) => { const m = x.match(RACE)?.[0].toLowerCase(); return m ? [/^latin/.test(m) ? 'hispanic' : m] : []; }));
/** An orientation, pronoun or race list by value, whatever the question is called. */
// A list names one side per option. A line naming both is a sentence, which the extension reads twice (attrs and idWords of it).
const orientList = (lines: string[]) => {
  const straight = lines.map((x) => /\b(?:straight|heterosexual)\b/i.test(x));
  const other = lines.map((x) => /\b(?:gay|lesbian|bisexual)\b/i.test(x));
  return lines.some((_, i) => straight[i] && !other[i]) && lines.some((_, i) => other[i] && !straight[i]);
};
const pronounList = (lines: string[]) => new Set(lines.flatMap((x) => x.match(/^\s*(he|she|they)\W*(?:him|her|them)\b/i)?.[1].toLowerCase() ?? [])).size >= 2;
const raceList = (lines: string[]) => raceTerms(lines).size >= 3;
const ELIG = new RegExp(AGE_ELIGIBILITY.join('|'), 'gim');
/** A required mark, wherever it stands; it parts the words beside it, so a space takes its place. */
const MARKS = /(?:[*✱＊]|\(required\))/gi;
const parted = (text: string): string => text.replace(MARKS, ' ').replace(/ +/g, ' ').replace(/^ | $/gm, '');

/** As written, or with the marks out: "Age *" and "Gender*Required" ask what the words ask. */
export const isVoluntary = (text: string): boolean => asksVoluntary(text) || asksVoluntary(parted(text));
function asksVoluntary(text: string): boolean {
  // An eligibility phrase keeps its words but "of age" / "old", which PERSONAL reads as asking the age; wherever it is
  // (attrs repeats the label). Anything else the text asks stays.
  const t = text.replace(ELIG, (m) => m.replace(/ (?:of age|old)\b/i, ''));
  const lines = t.split('\n');
  return VOLUNTARY.some(([re]) => re.test(t)) || ASK_ONLY.some((re) => re.test(t)) || genderList(t) || PERSONAL.test(t) || orientList(lines) || pronounList(lines) || raceList(lines);
}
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
export const resumeSlot = (fields: Field[], resumeName: string | null): string | undefined => {
  const slots = resumeName ? fields.filter((f) => f.kind === 'file' && !f.userValue && isResume(f) && aimOf(f) !== 'trap') : [];
  const named = (f: Field) => RESUME.test(f.label);
  const best = slots.find((f) => named(f) && !aimOf(f)) ?? slots.find((f) => aimOf(f) && !OTHER_DOC.test(f.label));
  return (best ?? slots.find(named) ?? slots[0])?.id;
};
/** A label without its trailing required mark ("*", "✱", "(required)"): what a review or record shows. */
export const unmarked = (label: string): string => label.replace(REQUIRED_MARK, '');
export const isEssay = (f: Field): boolean =>
  f.kind === 'textarea' || (f.kind === 'text' && /why |cover letter|tell us|describe|\(\d+ words/i.test(f.label));

type FieldClass = 'secret' | 'section-other' | `other:${string}` | 'pay' | `voluntary:${Topic}` | 'voluntary' | 'plain';
/** The first OTHERS word of a label, lowercased, one trailing "s" dropped ("Your managers" is "manager"). */
const relationOf = (label: string): string | null => label.match(OTHERS)?.[0].toLowerCase().replace(/s$/, '') ?? (OTHER_LABEL.test(label) && !HOW_HEARD.test(label) ? 'referrer' : null);
/** Wordings a heading must not carry: the label only. */
const OTHER_LABEL = /\breferrers?\b(?![- ]policy)|\bwho referred you\b|^\W*referred by\b|\b(?:employee )?referral(?:['’]s)? (?:name|e-?mail|phone)\b(?! (?:campaigns?|marketing)\b)|\bnames? and relationships?\b|\b(?:relative|family member)(?:['’]s) name\b|\byour (?:mother|father)(?:['’]s)? (?:\w+ )?name\b/i;
/** Where you heard of the job: naming a referrer there is one answer among others, not a question about them. */
const HOW_HEARD = /^\W*(?:how|where) did you hear\b/i;
/** The one cleaning step: label and section as the rules read them; options stay the page's own. */
export const entry = <F extends { label: string; section: string }>(f: F): F => ({ ...f, label: clean(f.label), section: clean(f.section) });
const GENDER = /\b(?:man|woman|male|female|non-?binary)\b/i;
const RACE = /\b(?:asian|black|african|white|caucasian|hispanic|latin[oax]?|native|american indian|alaska|pacific islander|hawaiian|two or more|multiracial)\b/i;
/** A closed allow-list: the whole normalized label must be one of these self-identification questions; its topic comes from the pattern. */
const ASKED: [RegExp, Topic][] = [
  [/^(?:(?:what is|how would you describe) )?(?:your )?(?:gender|sex)(?: identity)?$/, 'gender'],
  [/^(?:(?:what is|how would you describe) )?(?:your )?(?:race|ethnicity|race\/ethnicity|race and ethnicity|race identity|racial\/ethnic background)$/, 'race'],
  // "ethnicityies" is what normLabel makes of "ethnicity(ies)".
  [/^which (?:race|races|ethnicity|ethnicityies|ethnicities)(?: or ethnicities)? do you identify with$/, 'race'],
  [/^(?:veteran status|protected veteran status|are you a (?:protected )?veteran|are you a veteran or active member of the (?:united states|us|u s) armed forces)$/, 'veteran'],
  [/^(?:disability|disability status|do you have a disability|do you have a disability or chronic condition(?: (?:physical visual auditory cognitive mental emotional or other )?that substantially limits one or more of your major life activities including mobility communication(?: seeing hearing speaking)? and learning)?)$/, 'disability'],
];
/** Lowercase, "/" unspaced, no other punctuation, single spaces; then only the known trailing phrases ("select all that apply", "optional") dropped: the whole rest must match. */
const normLabel = (l: string): string =>
  l.replace(MARKS, ' ').toLowerCase().replace(/\s*\/\s*/g, '/').replace(/[^\p{L}\p{N}/\s]/gu, '').replace(/\s+/g, ' ').trim().replace(/(?: (?:please )?(?:select|mark|check) all that apply| optional)+$/, '');
const YES_NO = (o: string[]) => o.some((x) => /^yes\b/i.test(x.trim())) && o.some((x) => /^no\b/i.test(x.trim()));
/** The options read as the topic's own list: a gender term; two distinct race terms (latino is hispanic, so a Hispanic-only list is the always-ask question); for veteran an option naming it or a Yes/No form; for disability only an option naming it (a Yes/No disability question may ask about accommodation). */
const SELF_ID: Record<Topic, (o: string[]) => boolean> = {
  gender: (o) => o.some((x) => GENDER.test(x)),
  race: (o) => raceTerms(o).size >= 2,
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
export type SelfIdTopic = Topic | 'hispanic' | 'pronouns' | 'orientation' | 'transgender';
// The shapes below are matched against a whole `normLabel`: "convicted of a sex offense" is not the sex question.
const whole = (src: string) => new RegExp(`^(?:${src})$`);
/** The question that names its subject, after an optional lead-in. */
const noun = (n: string) => whole(String.raw`(?:(?:what is|what are|how would you describe|how do you identify|(?:please )?(?:select|share|indicate|identify)|which) )?(?:your )?(?:preferred )?(?:${n})|(?:which|what) (?:${n}) (?:do you identify (?:with|as)|best describes you)`);
/** The only questions a saved answer may be typed into. */
const TYPED: [SelfIdTopic, RegExp][] = [
  ['gender', noun('gender(?: identity)?|sex')],
  ['race', noun('race|races|ethnicity|ethnicities|races? or ethnicit(?:y|ies)|race/ethnicity|race and ethnicity|race identity|(?:racial(?:(?:/| or | and )ethnic)?|ethnic) (?:background|identity|group|origin)')],
  ['pronouns', noun('pronouns?')],
  ['orientation', noun('sexual orientation|sexuality|sexual identity')],
];
const ARE_YOU = String.raw`(?:are you|identify as|do you identify as) (?:an? )?`;
const CONSIDER = 'do you consider yourself (?:to be )?';
/** `ARE_YOU`, or "do you consider yourself": not for the by-value gender and race words. */
const ARE_OR_CONSIDER = `(?:${ARE_YOU}|${CONSIDER}(?:an? )?)`;
/** Questions answered from options only: the other nouns, and yes/no or by-value wordings. */
const PICKED: [SelfIdTopic, RegExp][] = [
  ...ASKED.map(([re, t]): [SelfIdTopic, RegExp] => [t, re]),
  ['veteran', noun('(?:protected )?veteran status')],
  ['veteran', whole(`${ARE_OR_CONSIDER}(?:protected )?veteran`)],
  ['disability', whole('do you consider yourself to have a disability')],
  ['disability', noun('disability(?: status)?')],
  ['hispanic', noun(String.raw`(?:hispanic|latin[oax])(?:(?: or |/| )latin[oax])?(?: origin)?`)],
  ['hispanic', whole(String.raw`${ARE_OR_CONSIDER}(?:of )?(?:hispanic|latin[oax])(?:(?: or |/| )latin[oax])?(?:(?: or |/| )(?:of )?spanish origin| origin)?`)],
  ['transgender', whole(`${ARE_OR_CONSIDER}transgender`)],
  ['gender', whole(`${ARE_YOU}(?:man|woman|male|female)`)],
  // normLabel drops the hyphen of "African-American".
  ['race', whole(`${ARE_YOU}(?:${RACE_ASKED.replace(/\[- \]/g, '[- ]?')})`)],
];
/** The topics a text asks as its whole question. A race question over a list is race only when the list has two race terms, hispanic when its one term is that, else null: the list answers something else. */
function namedTopics(f: Field, text: string): (SelfIdTopic | null)[] {
  const q = normLabel(text);
  const found = (listed(f) ? [...TYPED, ...PICKED] : TYPED).filter(([, re]) => re.test(q)).map(([t]): SelfIdTopic | null => {
    if (t !== 'race' || !listed(f)) return t;
    const r = raceTerms(f.options);
    return r.size >= 2 ? 'race' : r.has('hispanic') ? 'hispanic' : null;
  });
  return [...new Set(found)];
}
const unbracketed = (s: string) => s.replace(/\([^)]*\)/g, ' ');
/** What a form control's own attributes add to the nearby text: ids and class names joined by "-" or "_", and autocomplete="off". None is a question, whatever words it holds. */
const ID_TOKEN = /\w+(?:-\w+)+|\w*_\w*|\boff\b/g;
/** The sentences of the field's nearby text; the reader joins its parts with spaces, several where a part is empty. */
const sentences = (s: string) => s.split(/(?<=[.?!])\s+|\n|\s{2,}/);
/** The words of a label or nearby text that names no subject of its own ("Please select one", "Which best describes you?", "(optional)"). */
const GENERIC = new Set('please select choose one all that apply which best describes you how do identify self identification voluntary about your option answer orientation optional required check mark'.split(' '));
/** A text that names no subject: generic words and digits only. */
const isGeneric = (s: string): boolean => words(s).every((w) => GENERIC.has(w) || /^\d+$/.test(w));
/** The topics a list's options name when no text does. */
const optionTopics = (f: Field): SelfIdTopic[] => {
  if (!listed(f)) return [];
  const t = f.options.join('\n');
  const lines = t.split('\n');
  return ([['gender', genderList(t)], ['pronouns', pronounList(lines)], ['orientation', orientList(lines)], ['race', raceList(lines)]] as const).flatMap(([topic, hit]) => (hit ? [topic] : []));
};
/** The one self-identification topic a field asks, and where it was read from (the fill switch only): the label, else the nearby text, else (the nearby text only under a generic label; the options only when that text is generic too) the options. The first that names any topic decides, and two or more there is none. */
function selfIdRead(f: Field): { topic: SelfIdTopic; from: 'core' | 'label' | 'own' | 'options' } | null {
  if (!isVoluntary(texts(f)) || accommodation(f) || isSecret(f)) return null;
  const cls = classOf(f);
  if (cls === 'section-other' || cls.startsWith('other:') || cls === 'pay') return null; // another person's question and pay keep their own handling
  const read = [
    ['core', () => namedTopics(f, unbracketed(f.label))],
    ['label', () => namedTopics(f, f.label)],
    ['own', () => (!isGeneric(f.label) ? [null] : [...new Set(sentences(f.attrs).flatMap((x) => namedTopics(f, unbracketed(x))))])],
    // only under a generic label and nearby text: "Do you prefer a male or female interviewer?" lists genders and asks something else
    ['options', () => {
      const named = isGeneric(f.label) && isGeneric(f.attrs.replace(ID_TOKEN, ' ')) ? optionTopics(f) : [];
      // "orientation" is a generic word only for an orientation list: over Male/Female it asks something else
      return /\borientation\b/i.test(`${f.label} ${f.attrs}`) && named.some((t) => t !== 'orientation') ? [null] : named;
    }],
  ] as const;
  for (const [from, topics] of read) {
    const [topic, ...more] = topics();
    if (topic !== undefined) return topic && !more.length ? { topic, from } : null;
  }
  return null;
}
export const selfIdTopic = (f: Field): SelfIdTopic | null => selfIdRead(f)?.topic ?? null;
/** Sex at birth or being trans: not the gender the saved answer states. */
const OTHER_QUESTION = /\bassigned at birth\b|\btrans\b/i;
/** A gender list that splits cis from trans, or asks by birth: the saved gender does not say which to pick. */
const SPLITS_GENDER = /\b(?:cis|trans)(?:gender|masc\w*|fem\w*)?(?=[ -]?(?:wom[ae]n|m[ae]n|females?|males?)\b|\b)|\bassigned (?:(?:fe)?male )?at birth\b|\b(?:male|female)[ -]to[ -](?:male|female)\b|\ba[fm]ab\b|\b[mf]t[fm]\b/i;
/** A "won't say" answer: an option of a list, or one of the three stored values. */
const DECLINE = /\b(?:decline[sd]?|prefer not|do not wish|don['’]t wish|do not want to|don['’]t want to|choose not|rather not|not to (?:say|answer|disclose|self[- ]identify))\b/i;
export const isDecline = (d: string): boolean => DECLINE.test(d);
/** The switch is on only for `true`: any other stored value is off. */
export const fillsSelfId = (d: ApplyDetails): boolean => d.fillSelfId === true;
/** The saved answer of a topic; a value this build does not know is unset. */
const answerOf = (d: ApplyDetails, t: SelfIdTopic): string | undefined => ApplyDetails.shape[t].safeParse(d[t]).data;
/** One precedence for a form field or a saved question: secret > section-other > other(relation) > pay > voluntary(topic) > plain. */
export function classOf(f: Pick<Field, 'label' | 'name' | 'attrs' | 'section'> & { options?: string[] }): FieldClass {
  if (isSecret(f)) return 'secret';
  if (OTHERS.test(f.section)) return 'section-other';
  const rel = relationOf(f.label);
  if (rel) return `other:${rel}`;
  if (isPay({ label: f.label, name: null, attrs: '', section: '' })) return 'pay';
  const t = topicOf(f);
  return t ? `voluntary:${t}` : isVoluntary(ownTexts(f)) ? 'voluntary' : 'plain';
}

/** Whether `gate`'s two weak signs count too: the user's own plain question, and another person named in the label. */
const weakToo = (c: FieldClass): boolean => c === 'plain' || c.startsWith('other:');
/** The classes an "only you" field may take the user's saved answer in: never another person's section, a self-identification one. */
const ownAnswer = (c: FieldClass): boolean => c === 'plain' || c === 'pay' || c.startsWith('other:');

const AFFIRMATIONS: ReadonlySet<string> = new Set(['yes', 'no', 'true', 'ok', 'confirm', 'i confirm', 'please confirm', 'agree', 'agreed']);
const onlyYouOrPay = (f: Parameters<typeof isPay>[0]): boolean => gate(f, false) === 'you' || isPay(f);
/** The label does not say what is asked, so no saved answer is taken or stored for it: a box alone labelled only with an
 * affirmation, or a question that is "only you" or pay by its surroundings (a heading, nearby text) and not by its own words. */
const unnamed = (f: Field): boolean =>
  (loneBox(f) && AFFIRMATIONS.has(savedKey(f.label))) || (onlyYouOrPay(f) && !onlyYouOrPay({ label: f.label, options: f.options, placeholder: f.placeholder, name: null, attrs: '', section: '' }));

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
  // A short country name ("US", "UK") is the country the list writes in full, and nothing else is.
  const country = countryOption(options, want);
  if (country) return { option: country, loose: false };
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

export const ask = (f: Field, reason: Question['reason'], context: string | null = null, aim?: Aim): FillPlan => {
  const c = entry(f); // what it is read as; the question keeps the page's own label
  const g = aim ? null : gate(f, weakToo(classOf(c)));
  return {
    fieldId: f.id,
    action: 'ask',
    ask: {
      fieldId: f.id,
      label: f.label,
      // A textarea aimed at an AI, held, cut or serious gets the multi-line box, with no draft.
      kind: reason === 'essay' || ((aim || g || isCut(f) || seriousTopics(f).length) && f.kind === 'textarea') ? 'essay' : listed(f) ? 'choice' : 'text',
      // The select's own placeholder is shown as its empty choice, never offered as an answer.
      options: f.options.filter((_, i) => f.placeholder === null || i !== f.options.indexOf(f.placeholder)),
      required: f.required,
      reason,
      context: context ?? (OTHERS.test(c.section) ? f.section : null),
      draft: null,
      // Who must answer, for the card. A secret is not one of these.
      ...(g && g !== 'secret' && { gate: g }),
      rememberable: (g === null || g === 'you') && !unnamed(f) && !isCut(f) && !aim && reason !== 'voluntary' && !isVoluntary(texts(c)) && !OTHERS.test(c.section), // an other person's answer would later read as the user's own
      placeholder: f.placeholder,
      lookups: 0,
      folders: [],
      ...(aim && { aim }),
    },
  };
};
/** The saved phone for a box whose own country picker shows no country (backlog 288): `+1` and its ten digits, so the
 *  library picks the country from the code. Only for a US city and a number that carries no code of its own; every other
 *  saved number goes in exactly as it is. Never a typed value or a saved answer of that form: only the profile's phone. */
const picker = (f: Field, d: ApplyDetails): string | undefined => {
  if (f.noCountry !== true) return undefined;
  const saved = (d.phone ?? '').trim();
  if (saved.startsWith('+')) return undefined;
  const digits = saved.replace(/\D/g, '');
  if (digits.length !== 10 && !(digits.length === 11 && digits.startsWith('1'))) return undefined;
  if (!isUsPlace(d.city ?? '')) return undefined;
  return `+1${digits.length === 11 ? digits.slice(1) : digits}`;
};

const skip = (f: Field): FillPlan => ({ fieldId: f.id, action: 'skip' });
const leftAimed = (f: Field, aim: Aim): FillPlan => ({ ...skip(f), aimed: true, source: aim === 'trap' ? 'aimed' : 'left-blank' });
/** A field aimed at an AI with no answer from the user: an optional trap is left alone, anything else is asked. */
const aimed = (f: Field, aim: Aim): FillPlan => (aim === 'trap' && !f.required ? leftAimed(f, aim) : ask(f, 'required', null, aim));
/** An answer that is no option of the field: asked again for the reason it was asked; an optional field is left blank. */
const reask = (f: Field): FillPlan =>
  isVoluntary(texts(f)) ? ask(f, 'voluntary') : isPay(f) ? ask(f, 'salary') : f.required ? ask(f, 'required') : skip(f);

// Backlog 291: a field whose whole label asks for today gets today, in the format it asks for. The AI is never told the
// date (it guesses in some runs and leaves it in others), and a saved answer is never used: an old date would be wrong.
/** The labels that ask for today, as words: "Today's date", "Todays date", "Current date", "Date today". */
const TODAY = new Set(['todays date', 'current date', 'date today']);
/** A date format as three parts and two separators: MM/DD/YYYY, DD/MM/YYYY, YYYY-MM-DD or MM-DD-YYYY. M and D alone are unpadded, YY a two-digit year. */
const SHAPE = String.raw`[mdy]{1,4}\s*[/.\-]\s*[mdy]{1,4}\s*[/.\-]\s*[mdy]{1,4}`;
const FORMAT = new RegExp(String.raw`\b(([mdy]{1,4})\s*([/.\-])\s*([mdy]{1,4})\s*([/.\-])\s*([mdy]{1,4}))\b`, 'i');
const ANY_FORMAT = new RegExp(SHAPE, 'gi');
type DateFormat = { order: 'mdy' | 'dmy' | 'ymd'; sep: string; m: boolean; d: boolean; y: number };
/** The format a text names, or null: the parts in m/d/y order, one separator, each part one letter repeated. */
function formatOf(text: string): DateFormat | null {
  const m = FORMAT.exec(text);
  if (!m) return null;
  const parts = [m[2], m[4], m[6]].map((p) => p.toLowerCase());
  if (m[3] !== m[5] || parts.some((p) => !/^(.)\1*$/u.test(p))) return null;
  const order = parts.map((p) => p[0]).join('');
  if (order !== 'mdy' && order !== 'dmy' && order !== 'ymd') return null;
  // Each part by its letter, not by its place: YYYY-MM-DD has the year first.
  const width = (letter: string) => parts.find((p) => p[0] === letter)!.length;
  const mo = width('m'), da = width('d'), yr = width('y');
  return mo > 2 || da > 2 || (yr !== 2 && yr !== 4) ? null : { order: order as DateFormat['order'], sep: m[3], m: mo > 1, d: da > 1, y: yr };
}
/** Today as the field asks for it: a format it names, else MM/DD/YYYY. */
const todayIn = (iso: string, fmt: DateFormat | null): string => {
  const [y, mo, da] = iso.split('-');
  const part = (v: string, pad: boolean) => (pad ? v : String(Number(v)));
  const p = { y: fmt?.y === 2 ? y.slice(2) : y, m: part(mo, fmt?.m ?? true), d: part(da, fmt?.d ?? true) };
  const order = fmt?.order ?? 'mdy';
  return (order === 'ymd' ? [p.y, p.m, p.d] : order === 'dmy' ? [p.d, p.m, p.y] : [p.m, p.d, p.y]).join(fmt?.sep ?? '/');
};
/** The label asks for today: its whole words are one of the three, an apostrophe, a date format and a required mark aside. */
const asksToday = (label: string): boolean => TODAY.has(key(label.replace(/['’]/gu, '').replace(ANY_FORMAT, ' ').replace(REQUIRED_MARK, '')));

function rule(f: Field, c: ResolveCtx, resumeId?: string): FillPlan | null {
  if (theirs(f, c.flagged)) return { fieldId: f.id, action: 'keep', value: f.value, source: 'typed' };
  // A file field that addresses an AI is left empty and listed; a required one then stops the run as any file we cannot attach.
  if (f.kind === 'file' && aimOf(f) === 'trap') return leftAimed(f, 'trap');
  if (f.kind === 'file')
    return c.resumeName && f.id === resumeId ? { fieldId: f.id, action: 'upload', value: c.resumeName, source: 'resume-file' } : skip(f);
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
  const cls = classOf(entry(f));
  const key = unnamed(f) ? '' : savedKey(f.label); // no key: no saved answer by its words
  const label = savedKey(f.label.replace(/\((optional|e\.?\s?g\b[^)]*)\)/gi, '')).replace(/\./g, ''); // "U.S." is "us" to the profile rules
  const p = NOT_YOURS.test(f.label.replace(/authori[sz]ed to work/gi, '')) ? undefined : PROFILE.find(([re]) => re.test(label));
  const profiled = p?.[1](c.details);
  const byProfile = p && (put(f, p[0] === PHONE ? picker(f, c.details) ?? profiled : profiled, 'profile') ?? (p[0] === PLACE ? put(f, placeOption(f.options, profiled ?? '') ?? undefined, 'profile') : null));
  // Held (consent, signature, only the user's): never guessed. A profile value of the user's own question still fills, but never
  // as a signature; "only you" also takes their own word-for-word saved answer.
  const g = gate(f, weakToo(cls));
  if (g && g !== 'secret') {
    if (cls === 'plain' && g !== 'signature' && byProfile) return byProfile;
    const own = g === 'you' && ownAnswer(cls) && key ? c.saved.find((x) => x.key === key && !x.secret) : undefined;
    return (own && put(f, own.answer, 'saved', own.id)) || reask(f);
  }
  // Someone else's details by section, or a secret label naming someone else: asked (required) or skipped; never saved answers or the AI.
  if (cls === 'section-other' || (cls === 'secret' && (OTHERS.test(entry(f).section) || relationOf(entry(f).label)))) {
    if (!f.required) return skip(f);
    return ask(f, 'required', f.section || null);
  }
  // Named in the label only: a word-for-word non-secret saved answer, else asked (never the profile or the AI).
  if (cls.startsWith('other:')) {
    const s0 = key ? c.saved.find((x) => x.key === key && !x.secret) : undefined;
    return (s0 && put(f, s0.answer, 'saved', s0.id)) || reask(f);
  }
  // 291: a plain text or date box whose whole label asks for today gets today, in the format it asks for. Never the AI and
  // never a saved answer (an old date would be wrong); what the user typed stayed at the top, and a signature, consent or
  // secret holds the field above.
  if (cls === 'plain' && (f.kind === 'text' || f.kind === 'date')) {
    const text = clean(f.label);
    if (asksToday(text)) {
      // A date input takes no format of its own: it is always YYYY-MM-DD, whatever the page shows in it.
      const iso = c.today ?? localDay();
      return { fieldId: f.id, action: actionOf(f), value: f.kind === 'date' ? iso : todayIn(iso, formatOf(clean(f.placeholder ?? '')) ?? formatOf(text)), source: 'today' };
    }
  }
  if (byProfile) return byProfile;
  const on = fillsSelfId(c.details);
  const t = on ? selfIdTopic(f) : null;
  if (t) {
    const d = answerOf(c.details, t);
    if (!d) return ask(f, 'voluntary');
    const declined = isDecline(d);
    const noDecline = () => (f.required ? ask(f, 'voluntary') : skip(f));
    if (!listed(f)) return declined ? noDecline() : put(f, d, 'profile');
    // A Yes/No list or button pair could state the opposite of the question: the AI reads it.
    const m = matchOption(f.options, d);
    if (m && !m.loose && !YES_NO(f.options) && f.kind !== 'buttons') return { fieldId: f.id, action: actionOf(f), value: m.option, source: 'profile' };
    if (!declined) return volDetail(f, c.details) ? null : ask(f, 'voluntary');
    const [only, ...more] = f.options.filter(isDecline);
    return only !== undefined && !more.length ? { fieldId: f.id, action: actionOf(f), value: only, source: 'profile' } : noDecline();
  }
  // The class picks the detail (label first); option texts alone only make a field voluntary, so it is always asked.
  if (isVoluntary(texts(f))) {
    // The label's topic word picks the profile key (the nearby texts' only when the label names no topic word, gender or race value), set only on an exact option match (a loose pick could state the opposite); a Yes/No button pair never, its options could state the opposite of the question; never an accommodation question (label, attrs, section or an option) or a text naming two topics (the label, or the nearby text when the label names none; one profile detail answers only one of them), and a disability detail only when an option names disability (a bare Yes/No set may ask about accommodation).
    const named = VOLUNTARY.some(([re]) => re.test(f.label)) || GENDER.test(f.label) || RACE.test(f.label) ? f.label : ownTexts(f);
    const hits = VOLUNTARY.filter(([re]) => re.test(named));
    const own = hits[0];
    const exact = own?.[1] && c.details[own[1]] ? matchOption(f.options, c.details[own[1]]!) : null;
    // The switch adds answers and takes none away, except where the question is not the one the detail answers.
    const onlyYours = on && (isSecret(f) || OTHER_QUESTION.test(ownTexts(f)) || hits.length > 1 || (own?.[1] === 'race' && !SELF_ID.race(f.options)));
    if (exact && !exact.loose && !onlyYours && f.kind !== 'buttons' && !accommodation(f) && hits.filter(([, t]) => t).length < 2 && (own![1] !== 'disability' || SELF_ID.disability(f.options))) return { fieldId: f.id, action: actionOf(f), value: exact.option, source: 'profile' };
    // A self-identification list (see topicOf) with a known detail and no word-for-word option: a voluntary AI call maps it, reviewed as a check.
    return volDetail(f, c.details) && listed(f) ? null : ask(f, 'voluntary');
  }
  const s = key ? c.saved.find((x) => x.key === key) : undefined;
  // A saved salary is the user's earlier answer to a question always asked: reviewed like one (`asked`).
  const bySaved = s && put(f, s.answer, isPay(f) ? 'asked' : 'saved', s.id);
  if (bySaved) return bySaved;
  // The country list beside a phone, by its dial codes: the country of the city.
  if (label === 'country') {
    const dial = put(f, dialOption(f.options, c.details.city ?? '', c.details.phone ?? '') ?? undefined, 'profile');
    if (dial) return dial;
  }
  if (isPay(f)) return ask(f, 'salary', s ? `Your saved answer: ${s.answer}` : null); // a saved answer that is no option is shown, not lost
  // Before the essays: a secret text area is never drafted either.
  if (isSecret(f) || g === 'secret') return f.required ? ask(f, 'required') : skip(f); // never to the AI, never guessed
  if (isEssay(f)) return isCut(f) || seriousTopics(f).length ? reask(f) : ask(f, 'essay'); // a serious question is never drafted
  return null;
}

export function resolveRules(fields: Field[], ctx: ResolveCtx): { plans: FillPlan[]; leftover: Field[] } {
  const plans: FillPlan[] = [];
  const leftover: Field[] = [];
  const resumeId = resumeSlot(fields, ctx.resumeName);
  for (const f of fields) {
    // A null is the only way into an AI call, so a held or cut field stops here.
    const p = rule(f, ctx, resumeId) ?? (gate(f, true) || isCut(f) ? reask(f) : null);
    if (p) plans.push(p);
    else leftover.push(f);
  }
  return { plans, leftover };
}

export type MapOut = z.infer<typeof ApplyMapOutput>;
export type MapIn = Omit<Parameters<typeof prompts.applyMap>[0], 'job' | 'resume'>;

/** The AI's values for the leftover fields; `ai` null (error, timeout) leaves every field unknown. */
export function applyAi(fields: Field[], ai: MapOut | null): FillPlan[] {
  return fields.map((f) => {
    const cls = classOf(f);
    const a = ai?.fields.find((x) => x.id === f.id);
    const other = cls === 'section-other' || cls.startsWith('other:');
    const unknown = cls === 'pay' ? ask(f, 'salary') : f.required ? ask(f, 'required', other ? f.section || null : null) : skip(f);
    if (cls === 'secret' || cls === 'section-other') return unknown; // never an AI value
    if (cls.startsWith('voluntary') || isVoluntary(texts(f))) {
      // A voluntary value is kept only as an exact option the AI took from the profile.
      const m = a && a.value !== null && a.basis === 'profile' && listed(f) ? matchOption(f.options, a.value) : null;
      return m && !m.loose ? { fieldId: f.id, action: actionOf(f), value: m.option, source: 'guess' } : ask(f, 'voluntary');
    }
    if (cls !== 'plain') return unknown; // any class not handled above
    if (a?.aimedAtAi) return aimed(f, 'trap'); // the model's second opinion: its value is dropped
    return (a && a.value !== null && a.basis !== 'unknown' && put(f, a.value, 'guess')) || unknown;
  });
}

const fieldIn = (f: Field) => ({ id: f.id, label: f.label, type: f.kind, required: f.required, ...(f.options.length ? { options: f.options } : {}) });

/** The saved answer a voluntary call may map onto the field's options; none for a `SPLITS_GENDER` list. Switch on: `selfIdRead`'s topic, and a "won't say" answer is never for the AI. Off: the class's topic. */
function volDetail(f: Field, details: ApplyDetails): string | undefined {
  const on = fillsSelfId(details);
  const topic = on ? selfIdTopic(f) : topicIn(classOf(f));
  if (!topic || (topic === 'gender' && f.options.some((o) => SPLITS_GENDER.test(o)))) return undefined;
  const detail = on ? answerOf(details, topic) : details[topic];
  // "not a protected veteran" does not say "not a veteran": asked, unless the question or an option says "protected" and no option says "not a veteran".
  if (topic === 'veteran' && detail === 'I am not a protected veteran' && (!/\bprotected\b/i.test([volLabel(f), ...f.options].join('\n')) || f.options.some((o) => /\bnot an? veteran\b/i.test(o)))) return undefined;
  return detail && !(on && isDecline(detail)) ? detail : undefined;
}

/** The question a voluntary call carries: the label, plus the one sentence of the nearby text when the topic was read from there (only with the switch on: an off-mode topic is always in the label). */
function volLabel(f: Field): string {
  if (selfIdRead(f)?.from !== 'own') return f.label;
  const question = sentences(f.attrs).find((x) => namedTopics(f, unbracketed(x)).length);
  return question ? `${f.label}\n${question.trim().slice(0, 200)}` : f.label;
}

export type VolIn = { field: Field; input: MapIn };
/** One voluntary input per field with a known answer: that field and its own detail, and nothing else (I15). */
function volInputs(leftover: Field[], details: ApplyDetails): VolIn[] {
  return leftover.flatMap((f) => {
    const detail = listed(f) ? volDetail(f, details) : undefined;
    if (!detail) return [];
    return [{ field: f, input: { fields: [{ ...fieldIn(f), label: volLabel(f), detail }], candidate: {}, saved: [] } }];
  });
}

/** The applyMap inputs apart from job and resume. Main: plain fields, the profile and the saved answers sent (no voluntary, secret or long-number one). Voluntary: see `volInputs`. A field in neither is asked or skipped. */
export function mapInputs(leftover: Field[], details: ApplyDetails, saved: SavedAnswer[]): { main: MapIn; mainFields: Field[]; vol: VolIn[]; sent: SavedAnswer[] } {
  const sent = saved.filter((s) => !isVoluntary(s.question) && !aimOf({ label: s.question, options: [] }) && !isSecret({ name: null, attrs: '', label: s.question }) && !longNumber(s.answer));
  // Allow-lists: any other class (secret, section-other, bare voluntary) stays out of the main call.
  const mainFields = leftover.filter((f) => {
    const c = classOf(f);
    return c === 'plain' && !isVoluntary(texts(f));
  });
  return {
    main: { fields: mainFields.map(fieldIn), candidate: Object.fromEntries(CANDIDATE.flatMap((k) => (details[k] ? [[k, details[k]]] : []))), saved: sent.map((s) => ({ q: s.question, a: s.answer })) },
    mainFields,
    vol: volInputs(leftover, details),
    sent,
  };
}
