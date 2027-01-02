// What a question asks for that is never saved, in the browser or in the app: self-identification, passwords and codes (backlog 287). The same
// words hold these from the AI (apps/api fill/held.ts, fill/resolve.ts, fill/policy.ts). The page is hostile: every text here is its own.
import { type Field, isSecret, REQUIRED_MARK } from './form-scan';

const AGE = String.raw`(?:16|18|21|eighteen|twenty[- ]one)(?: \((?:16|18|21)\))?`;
/** Being old enough to work: the user's own to answer (the extension's `YOURS`), not a personal detail. */
export const AGE_ELIGIBILITY: string[] = [
  String.raw`\b${AGE}(?: years)?(?: of age| old)? (?:or|and) (?:older|over|above)\b`,
  String.raw`\b(?:are you|you are|you['’]re) (?:at least |over |above |under |older than )(?:the age of )?${AGE}(?:(?: years| yrs)? (?:of age|old)\b|(?=\s*(?:$|[?.*:(,]|years\b|yrs\b)))`,
  String.raw`\bare you (?:16|18|21)\+|\b(?:at least|over|under) (?:the age of ${AGE}|${AGE} years (?:of age|old))\b`,
  String.raw`\bare you ${AGE} years (?:of age|old)(?=\s*(?:$|[?*]))`,
  String.raw`^(?:at least|over|above) (?:16|18|21)(?=\s*(?:$|[?.*:(]))`,
];
// ponytail: homoglyphs (a Cyrillic "а" inside a word) pass. Upgrade: a confusables table.
/** What the words are looked for in: invisible, control and format characters and marks that do not compose dropped, every dash "-", spaces folded, NFKC. */
export const clean = (s: string): string =>
  s
    .replace(/\p{Cs}/gu, '') // lone surrogates first: two left side by side would join into a new character
    .replace(/[\s\x85]+/g, ' ')
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/gu, '')
    .normalize('NFKC')
    .replace(/\p{M}/gu, '')
    .normalize('NFKC') // again: letters a mark stood between may now compose
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
/** An id or name read as words: "expected_pay", "smsConsent". */
export const idWords = (s: string) => s.replace(/([a-z0-9])([A-Z])|([A-Z])([A-Z][a-z])/g, '$1$3 $2$4').replace(/[_-]+/g, ' ');

// ponytail: phrase lists in English; an unknown wording passes. Upgrade: add the wording with a row in policy.spec.ts.
// Each text (label, section, attrs, option) is one line, so ^ and $ are the start and end of one of them.
export const words = (...alternatives: string[]): RegExp => new RegExp(alternatives.join('|'), 'im');

/** Whether a field's words name the resume, however it is spelled: "Resume", "Résumé" (the accents composed or not), "CV", "Currículum" (backlog 302). */
export const namesResume = (text: string): boolean => /resume|\bcv\b|curriculum/i.test(text.normalize('NFD').replace(/\p{M}/gu, ''));

/** Secrets isSecret does not name: "social" alone, and plural or "#" passport and licence numbers. */
const SECRET = words(
  String.raw`\b(?:your|of) social(?: security)?(?=\s*(?:$|[?.:*(#]|numbers?\b|no\b))`,
  String.raw`\b(?:last (?:4|four)|digits)(?: digits)? of (?:your |the )?social\b`,
  String.raw`\b(?:passport|licen[cs]e)s? ?(?:numbers\b|nos\b|#)`,
  String.raw`\b(?:mother|father)(?:['’]s)? family name\b`,
  String.raw`\bmemorable (?:word|phrase|information)\b`,
  String.raw`\bname of your first pet\b(?! project)|\bfirst pet['’]?s name\b`,
  // To the end of the question: "6-digit code systems" is about codes.
  String.raw`\b(?:4|5|6|8|four|five|six|eight)[- ]digit (?:code|passcode)(?=\s*(?:$|[*:?(.]))`,
  String.raw`^(?:(?:your|enter (?:the|your)) )?recovery codes?\b|\byour recovery codes?\b`,
  // Bank account, IBAN, routing number and sort code are isSecret's already.
  String.raw`\bbank(?:ing)? (?:details|information)\b`,
);
export type Texts = Pick<Field, 'label' | 'name' | 'attrs' | 'section'> & { options?: string[]; kind?: Field['kind']; placeholder?: string | null };
/** A text without its required marks, at the end or the front: the patterns start and end where the words do. */
export const bare = (s: string) => clean(s).replace(REQUIRED_MARK, '').replace(/^(?:(?:[*✱]|\(required\)) ?)+/i, '');
/** A field's own words, cleaned and apart. */
export const readTexts = (f: Texts) => {
  const c = { name: f.name && clean(f.name), label: bare(f.label), section: bare(f.section), attrs: clean(f.attrs), options: (f.options ?? []).map(bare) };
  const own = [c.label, c.attrs, idWords(c.attrs), idWords(c.name ?? '')].join('\n');
  const asked = [c.label, c.section, c.attrs, idWords(c.attrs), idWords(c.name ?? '')].join('\n');
  return { ...c, asked, mine: own, own: [own, ...c.options].join('\n'), all: [asked, ...c.options].join('\n') };
};
/** A password, a code or another secret. */
export const asksSecret = (c: { name: string | null; label: string; asked: string }): boolean =>
  isSecret({ name: c.name, label: c.label, attrs: c.asked }) || SECRET.test(c.asked);

/** The detail a voluntary question is answered from; null: always asked. */
export type Topic = 'gender' | 'race' | 'veteran' | 'disability';
export const VOLUNTARY: [RegExp, Topic | null][] = [
  [/\b(?:genders?|sex)\b/i, 'gender'],
  [/\b(?:races?|ethnic(?:ity|ities)?|racial (?:background|identity|group|origin))\b/i, 'race'],
  [/\bveterans?\b/i, 'veteran'],
  [/\b(?:disabilit(?:y|ies)|disabled(?![\s-]*veterans?\b)|handicap(?:s|ped|ping)?)\b/i, 'disability'],
  [/\b(?:hispanic|latin[oax]s?|sexual orientation|lgbt|transgender|pronouns?)/i, null],
];
export const GENDER = /\b(?:man|woman|male|female|non-?binary)\b/i;
export const RACE = /\b(?:asian|black|african|white|caucasian|hispanic|latin[oax]?|native|american indian|alaska|pacific islander|hawaiian|two or more|multiracial)\b/i;

// The end of an asked phrase, so "impairment testing experience" or "member of the reserve study committee" miss.
const END = String.raw`(?=\s*(?:[?,.;:/*(!]|\s[-–—]\s|or\b|and\b|in\b|that\b|which\b|before\b|including\b|at\b|for\b|during\b|within\b|since\b|as\b|of\b|$))`;
// The service a self-ID question names; the served and member-of phrases share it.
const SERVICE = String.raw`(?:armed forces|military|active duty(?: military)?|(?:army |air )?national guard|reserves?|army|navy|air force|marine corps|marines|coast guard|space force)`;
const phrase = (src: string) => new RegExp(src, 'im');
/** The race values a question may ask about by name. */
export const RACE_ASKED = String.raw`asian|black|white|caucasian|african[- ]american|native[- ]american|american indian|alaska native|pacific islander|native hawaiian`;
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
export const genderList = (t: string) => MALE.test(t) && FEMALE.test(t);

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
export const raceTerms = (lines: string[]): Set<string> =>
  new Set(lines.flatMap((x) => { const m = x.match(RACE)?.[0].toLowerCase(); return m ? [/^latin/.test(m) ? 'hispanic' : m] : []; }));
/** An orientation, pronoun or race list by value, whatever the question is called. */
// A list names one side per option. A line naming both is a sentence, which the extension reads twice (attrs and idWords of it).
export const orientList = (lines: string[]) => {
  const straight = lines.map((x) => /\b(?:straight|heterosexual)\b/i.test(x));
  const other = lines.map((x) => /\b(?:gay|lesbian|bisexual)\b/i.test(x));
  return lines.some((_, i) => straight[i] && !other[i]) && lines.some((_, i) => other[i] && !straight[i]);
};
export const pronounList = (lines: string[]) => new Set(lines.flatMap((x) => x.match(/^\s*(he|she|they)\W*(?:him|her|them)\b/i)?.[1].toLowerCase() ?? [])).size >= 2;
export const raceList = (lines: string[]) => raceTerms(lines).size >= 3;
const ELIG = new RegExp(AGE_ELIGIBILITY.join('|'), 'gim');
/** A required mark, wherever it stands; it parts the words beside it, so a space takes its place. */
export const MARKS = /(?:[*✱＊]|\(required\))/gi;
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
/** A section that is a self-identification block, whatever its questions are called. */
const VOLUNTARY_SECTION = words(String.raw`\bself[- ]identification\b|\bdemographics?\b|\bdiversity\b|\bequal (?:employment )?opportunit(?:y|ies)\b|\beeoc?\b`);

const PEOPLE = String.raw`(?:asian|black|african[- ]american|white|caucasian|hispanic|latin[oaxe]|middle eastern|north african|native hawaiian|american indian|native american|alaska native|indigenous|(?:other )?pacific islander|south asian|east asian)`;
const LOVES = String.raw`(?:bisexual|gay|lesbian|heterosexual|straight|queer|asexual|pansexual)`;
const LIST = (one: string) => String.raw`${one}(?:(?:,? (?:or|and) |, ?| ?/ ?)${one})*(?: american)?(?: ?\(.*\))?`;
/** An answer that is self-identification by itself, whatever it stands under: a box of its own, or one of a question's. */
const IDENTITY = new RegExp(`^(?:${[
  String.raw`(?:i am |i identify as )?(?:an? )?(?:(?:cis(?:gender)?|trans(?:gender)?)[- ])?(?:wom[ae]n|m[ae]n|female|male|non[- ]?binary|gender[- ]?(?:queer|fluid|non-?conforming)|transgender|cisgender|two[- ]spirit)(?: person)?`,
  LIST(PEOPLE), LIST(LOVES), 'two or more races|multiracial|biracial', String.raw`(?:he|she|they) ?/ ?(?:him|his|hers?|them|theirs?)\b.{0,20}`,
].join('|')})$`, 'i');
/** Two choices that are: one alone may be a product, and black and white are colours. */
const identityList = (options: string[]) => {
  const own = options.map(bare).filter((o) => IDENTITY.test(o));
  return own.length > 1 && !own.every((o) => /^(?:black|white)$/i.test(o));
};

/** Where you heard of the job: the page's own word, and it can be wrong (backlog 310). */
export const HOW_HEARD = /^\W*(?:how|where) did you hear\b/i;
/** The choices together are a self-identification list, whatever the question is called (backlog 310). */
const selfIdList = (options: string[]): boolean => {
  const lines = options.map(bare);
  return genderList(lines.join('\n')) || raceList(lines) || orientList(lines) || pronounList(lines) || identityList(lines);
};
/** Whether the question is a voluntary one, read from `text`: the caller's own words and choices. A "how did you hear"
 *  label is not made voluntary by its choices (backlog 310): the label is the page's own word and can be wrong, so the
 *  choices are read out of it, and its own words, name, attributes and section still make it voluntary. Choices that
 *  together are a self-identification list hold it whatever the label. */
export const isVoluntaryField = (f: Texts, text: string): boolean => {
  const c = readTexts(f);
  if (!HOW_HEARD.test(c.label)) return isVoluntary(text);
  return selfIdList(c.options ?? []) || isVoluntary(c.asked);
};
/** A self-identification question, or one in such a section, whatever it is called. */
export const asksSelfId = (f: Texts): boolean => isVoluntaryField(f, readTexts(f).all) || VOLUNTARY_SECTION.test(clean(f.section));

/** A code that was sent to the person, or words that open an account, as `asksSecret` does not name them: asked for, not asked about. */
const SENT_CODE = words(
  String.raw`^(?:please )?(?:(?:enter|type|input|paste|provide) )?(?:in )?(?:(?:the|your|a) )?(?:(?:\d+|four|six|eight)[- ](?:digit|character) )?(?:(?:confirmation|authentication|login|log[- ]in|sign[- ]in|e-?mail|text|one[- ]time|temporary|unique) )?code(?=\s*(?:$|[?.:*(,]|(?:we|that|which|you|sent|from|e-?mailed|texted|in)\b))`,
  String.raw`\b(?:\d+|four|six|eight)[- ](?:characters?|digits?)\b.{0,20}\b(?:sent|e-?mailed|texted)\b`,
  String.raw`\bpass ?(?:phrase|code|key)\b`,
);
/** Why the answer is not to be kept anywhere; null: it may be. What is in doubt is left out. */
export const neverSaved = (f: Texts): 'secret' | 'self-id' | null =>
  asksSecret(readTexts(f)) || (f.kind !== 'textarea' && SENT_CODE.test(bare(f.label))) ? 'secret'
    : asksSelfId(f) || IDENTITY.test(bare(f.label)) || identityList(f.options ?? []) ? 'self-id' : null;
