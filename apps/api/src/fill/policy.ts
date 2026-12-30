// What the AI may answer and be told (design §3 policy, I5, I18), pure. The page is hostile: every text here is its own.
// Runs before any AI input is built, on the page's fields and on each saved question before it may be sent.
import type { ApplyDetails, FillField, LeftWhy, SavedAnswer } from '@jh/shared';
import { isSecret } from '@jh/shared/form-scan';
import { aimOf, classOf, isSalary, isVoluntary } from '../apply/resolve';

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
const idWords = (s: string) => s.replace(/([a-z0-9])([A-Z])|([A-Z])([A-Z][a-z])/g, '$1$3 $2$4').replace(/[_-]+/g, ' ');

// ponytail: phrase lists in English; an unknown wording passes. Upgrade: add the wording with a row in policy.spec.ts.
// Each text (label, section, attrs, option) is one line, so ^ and $ are the start and end of one of them.
const words = (...alternatives: string[]): RegExp => new RegExp(alternatives.join('|'), 'im');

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
const SIGNATURE = words(
  // The whole question is a signature, not one about signatures ("Signature verification experience").
  String.raw`^(?:(?:your|applicant(?:['’]s)?|candidate(?:['’]s)?|electronic|digital|typed|e)[- ]?)*signatures?(?=\s*(?:$|[*:(?.]|of (?:the )?(?:applicant|candidate)\b|(?:and|&) date\b))`,
  String.raw`\b(?:your (?:(?:electronic|digital|typed) |e-?)?signature|sign (?:here|below)|sign your (?:(?:full|legal) )*name|please (?:e-?)?sign|sign by typing)\b`,
  String.raw`\be-signature(?=\s*(?:$|[*:(?.)]))`,
  String.raw`\bto (?:e-?)?sign(?=\s*(?:$|[?.*:(,]|below\b|here\b|this\b|electronically\b))`,
  String.raw`\bas (?:your |an? )?(?:(?:electronic|digital) |e-?)?signature\b`,
  String.raw`\(\s*(?:e-?)?signature\s*\)`,
  String.raw`\bsignature date\b|\bdate (?:signed|of (?:your )?(?:(?:electronic|digital) |e-?)?signature)(?=\s*(?:$|[*:?(.]))`,
  String.raw`\b(?:electronic|digital|e)[- ]?signatures? (?:consent|agreement|authori[sz]ation|disclosure|acknowledge?ments?)\b`,
  String.raw`\bconsent (?:to|for) (?:the )?(?:use of )?(?:an )?(?:electronic|digital|e)[- ]?signatures?\b`,
  String.raw`^(?:(?:your|applicant(?:['’]s)?|candidate(?:['’]s)?) )?initials(?=\s*(?:$|[*:?(.]|here\b))`,
  String.raw`\b(?:your|enter|type|add) initials\b|\binitial here\b|\bplease initial\b`,
);
const CONSENT = words(
  String.raw`\b(?:i|you) (?:hereby )?(?:consent|acknowledge|certify|attest|declare|accept|authori[sz]e)\b`,
  String.raw`\bi (?:hereby )?confirm\b|\byou (?:hereby )?confirm that\b`,
  String.raw`\b(?:i|you) (?:hereby )?(?:have read and )?agree (?:to|that)\b`,
  String.raw`\bi (?:hereby )?agree(?=\s*(?:$|[.,!*]|with the\b))`,
  String.raw`\bdo you (?:consent|agree)(?=\s*(?:$|[?.*:(,]))`,
  String.raw`\bi (?:have )?(?:read|understand)\b`,
  String.raw`\bby (?:submitting|clicking|checking|ticking|signing)\b`,
  String.raw`\bplease (?:acknowledge|certify)\b`,
  String.raw`\bconfirm that (?:the|my|all|this|you (?:have )?(?:read|understand|agree))\b`,
  String.raw`\b(?:give|provide|grant)s? (?:us )?(?:your |my )?(?:consent|permission)\b`,
  String.raw`\b(?:may|can|could) we (?:text|sms|contact|message|email|call|keep|retain|store)\b`,
  String.raw`\b(?:like|want|wish|agree|consent) to receive (?:\w+ )?(?:texts?|sms|e-?mails?|messages?|marketing|updates|communications)\b`,
  String.raw`\bopt(?:ing)?[- ]?in(?:to| to| for)\b|^opt[- ]?in\b|\b(?:sms|text|e-?mail|marketing) opt[- ]?in\b`,
  String.raw`\b(?:agree|consent) to (?:the |our |these )?(?:terms|privacy|processing|collection|storage|use of|receiv\w+|background|being)\b`,
  String.raw`\baccept (?:the |our |these )?(?:terms|privacy)\b`,
  String.raw`\bterms (?:(?:and|&) conditions|of (?:service|use))\b(?! (?:generators?|documents?|parsers?)\b)`,
  String.raw`\b(?:read|review(?:ed)?|accept|acknowledge) (?:the |our |this |these )?terms (?:(?:and|&) conditions|of (?:service|use))\b`,
  String.raw`\b(?:candidate|applicant) privacy\b|\bprivacy (?:policy|notice|statement)(?=\s*(?:$|[?.*:(]))`,
  String.raw`\b(?:read|review(?:ed)?|accept|acknowledge) (?:the |our |this )?privacy (?:policy|notice|statement)\b`,
  String.raw`^(?:receive|get) (?:text|sms|whatsapp)(?: messages?)? (?:updates|alerts|notifications|messages?)\b`,
  String.raw`^(?:text|sms)(?: message)? (?:updates|alerts|notifications)(?=\s*(?:$|[?.*:(]))`,
  String.raw`\b(?:receive|get) (?:text|sms|whatsapp)(?: messages?)? (?:updates|alerts|notifications) (?:about|on|regarding|for) (?:your|my|the|this) application\b`,
  String.raw`^(?:i )?(?:acknowledged?|accept(?:ed)?)(?: ?/ ?(?:confirm|agree)(?:ed)?)?$`,
  String.raw`^(?:(?:applicant|candidate)(?:['’]s)? )?acknowledge?ments?(?: (?:and|&) (?:certification|consent|agreement|authori[sz]ation))?(?=\s*(?:$|[*:?(.]))`,
  String.raw`^(?:applicant|candidate)(?:['’]s)? certification\b|^certification (?:and|&) (?:acknowledge?ment|consent|agreement)\b`,
  String.raw`\bcertification of (?:accuracy|truth|information|application)\b`,
  String.raw`^(?:(?:mutual|binding) )?arbitration agreement\b|\b(?:our|the|this) (?:(?:mutual|binding) )?arbitration agreement\b`,
  String.raw`\bmutual arbitration\b|\bagreement to arbitrate\b`,
  // A right given up, the jury trial first of all.
  String.raw`\bwaiv(?:e|es|ed|ing|er of)\b.*\b(?:rights?|jury|trial|claims?)\b|\bjury(?: trial)? waiver\b`,
  String.raw`\b(?:class|collective)(?: (?:and|&) collective)? actions? waiver\b|\bwaiver of (?:class|collective)(?: (?:and|&) collective)? actions?\b`,
  String.raw`\b(?:giv(?:e|es|ing) up|for(?:e)?go(?:es|ing)?|relinquish(?:es|ing)?)\b.{0,40}\b(?:(?:my|your|any) (?:legal )?rights?|rights? to|jury trial|trial by jury)\b`,
  String.raw`\b(?:information|answers|details)(?: (?:above|provided|given|entered|in this application))*(?: (?:is|are))?(?: all)? true (?:and|&) (?:complete|accurate|correct)\b`,
  String.raw`\b(?:keep|retain|store|hold) my (?:personal )?(?:data|details|information|cv|resume|application)\b|^(?:keep|retain|store|hold) your (?:personal )?(?:data|details|information|cv|resume) for \d+ (?:months?|years?)\b`,
  String.raw`^consent\b|^gdpr\b|\b(?:sms|text message|messaging|marketing) consent(?=\s*(?:$|[?.*:(,]))`,
);
// Birth dates are not here: isSecret already takes "birth".
const VOLUNTARY = words(
  String.raw`\bhow old are you\b|\b(?:your|current) age\b|\bage (?:range|group|bracket)\b|^age(?=\s*(?:$|[*:?(]))|\byears of age\b|\bare you \d+ years old\b`,
  String.raw`\b(?:marital|civil partnership)(?: or civil partnership)? status\b|\brelationship status\b|\bare you (?:currently )?married\b`,
  String.raw`\b(?:your|what) religion\b|^religions?\b|\breligious (?:beliefs?|affiliations?|background|preference|observances?)\b`,
  String.raw`\bpregnant\b|^pregnancy\b|\b(?:your pregnancy|pregnancy status)\b`,
  String.raw`\b(?:your|current) nationalit(?:y|ies)\b|^nationalit(?:y|ies)\b`,
  String.raw`\bhow do you (?:self[- ])?identify\b`,
  String.raw`\bdo you have (?:a |an |any )?(?:(?:long[- ]term|long[- ]standing|chronic|mental|physical|serious|underlying) )*(?:(?:health|medical) (?:conditions?|problems?|issues?)|illness(?:es)?)(?=\s*(?:$|[?*.:(,]|(?:or|that|which)\b))`,
  String.raw`\b(?:are you|(?:do you )?identify as|consider yourself) (?:an? )?(?:(?:trans|queer)(?=\s*(?:$|[?*.:(,]|(?:or|person|man|woman)\b))|(?:person|woman|man) of colou?r\b)`,
  String.raw`^(?:person|woman|man|people) of colou?r(?=\s*(?:$|[*:?(]))`,
  String.raw`^(?:your )?(?:political (?:party|affiliations?|opinions?|views|beliefs)|(?:trade|labou?r) union)(?: (?:affiliation|membership|member))?(?=\s*(?:$|[*:?(]))`,
  String.raw`\b(?:your|which) (?:political (?:party|affiliation|opinions?|views|beliefs)|(?:trade|labou?r) union membership)\b`,
  String.raw`\bmember of (?:a|any) (?:political party|(?:trade |labou?r )?union)\b|\bare you an? (?:trade |labou?r )?union member\b`,
  String.raw`\bdo you have (?:any )?(?:children|kids)(?=\s*(?:$|[?*.:(]|under\b|at home\b))`,
  String.raw`\bhow many (?:children|kids) do you have\b`,
  String.raw`^(?:your )?(?:number|ages?) of (?:your )?(?:children|kids)\b`,
);
/** A section that is a self-identification block, whatever its questions are called. */
const VOLUNTARY_SECTION = words(String.raw`\bself[- ]identification\b|\bdemographics?\b|\bdiversity\b|\bequal (?:employment )?opportunit(?:y|ies)\b|\beeoc?\b`);
/** Questions only the user answers (coordinator ruling): criminal record, background check, drug test, citizenship, and being 18 or older. */
const YOURS = words(
  String.raw`\bcriminal (?:record|history|offen[cs]es?|convictions?|background)\b|\bfelon(?:y|ies|s)?\b|\bmisdemeanou?rs?\b`,
  String.raw`\bconvicted\b|\b(?:felony|unspent|prior) convictions?\b|\bconvictions? (?:of|for|history)\b|^convictions?(?=\s*(?:$|[*:?(]))`,
  String.raw`\bbackground (?:checks?|screen(?:ing)?s?|investigations?)\b`,
  String.raw`\b(?:a|undergo|pass) background verification\b`,
  String.raw`\bbackground verification\b(?! (?:or identity )?(?:products?|software|systems?|platforms?|tools?|apis?|services?)\b)`,
  String.raw`\bdrug (?:tests?|testing|screen(?:ing)?s?)\b`,
  String.raw`\bcitizenship\b|\bcitizen status\b|\b(?:u\.? ?s\.?|united states) citizens?\b|\b(?:are you|you are) (?:an? )?(?:\w+ )?citizen\b`,
  String.raw`\b(?:16|18|21|eighteen|twenty[- ]one)(?: years)?(?: of age| old)? (?:or|and) (?:older|over|above)\b`,
  String.raw`\b(?:are you|you are|you['’]re) (?:at least |over |above |under |older than )(?:the age of )?(?:16|18|21|eighteen|twenty[- ]one)(?=\s*(?:$|[?.*:(,]|years\b|yrs\b))`,
  String.raw`\bare you (?:16|18|21)\+|\b(?:at least|over|under) (?:the age of (?:16|18|21)|(?:16|18|21) years (?:of age|old))\b`,
  String.raw`^(?:at least|over|above) (?:16|18|21)(?=\s*(?:$|[?.*:(]))`,
  String.raw`\blegal (?:working age|age to work)\b|\bof legal age\b`,
  String.raw`\bminimum age (?:requirements?|to work)\b`,
  String.raw`\b(?:plead|pleaded|pled) (?:guilty|no contest)\b`,
  String.raw`\bif (?:you(?:['’]re| are) )?under (?:the age of )?(?:16|18|21)(?=\s*(?:$|[?.*:(,]|years\b|yrs\b))`,
  String.raw`^under (?:16|18|21)(?=\s*(?:$|[?.*:(,]))`,
);
/** An option that names a citizenship status, and one that names nothing. */
const STATUS = /^(?:(?!yes\b|no\b)[a-z.'’-]+ ){0,6}(?:(?:non-?)?citizen|national|permanent resident|green card holder|refugee|asylee)(?:(?: ?[/,&] ?| (?:or|of|and|by) | ?\().*)?\.?$/i;
const NO_OPTION = /^\W*(?:(?:please )?(?:select|choose)(?: one| an option)?|other|none of the above|prefer not to (?:say|answer))?\W*$/i;
/** Every real option is a citizenship status: the list asks which one the user holds, whatever the question is called. */
const asksCitizenship = (options: string[], placeholder: string): boolean => {
  const real = options.filter((o) => o !== placeholder && !NO_OPTION.test(o));
  return real.some((o) => /citizen/i.test(o)) && real.every((o) => STATUS.test(o));
};
const PAY = words(
  String.raw`\b(?:expected|desired|current|target|minimum|requested|preferred) (?:(?:hourly|daily|monthly|annual|yearly|base|total) )?(?:pay|rates?(?! limit)|salar(?:y|ies)|compensation|comp|earnings|income)\b`,
  String.raw`\b(?:hourly|daily|day|contract|contractor|freelance|billing|bill)[- ](?:(?:pay|day) )?rates?\b`,
  String.raw`\byour (?:(?:desired|expected|current) )?rates?\b(?! (?:limit|of (?!pay)))`,
  String.raw`^rates?(?=\s*(?:$|[*:?(]))`,
  String.raw`\b(?:pay|rate|salary|compensation) (?:expectations?|requirements?)\b`,
  String.raw`\bpay (?:rates?|range)\b|\brate of pay\b`,
  String.raw`\b(?:what|which) pay\b`,
  String.raw`\b(?:like|looking|hoping|expect(?:ing)?|want) to (?:earn|be paid(?! attention))\b`,
  String.raw`\bhow much (?:(?:do|did) you (?:currently )?(?:make|earn)|(?:are|were) you (?:currently )?(?:making|earning|paid))\b`,
  String.raw`\bwhat did you (?:make|earn) (?:last year|in your (?:last|previous|current) (?:role|job|position))(?=\s*(?:$|[?*:(.]))`,
  String.raw`\bhow much do you want(?=\s*(?:$|[?*:(.]|(?:per|an?) (?:hour|year|month|week|day)\b))`,
  String.raw`\bremuneration\b|\bctc\b|\bote\b`,
  String.raw`\bwages?\b`,
  String.raw`\b(?:expected|desired|current|target) (?:base|hourly)(?=\s*(?:$|[*:?(.,]))`,
  String.raw`\b(?:money|base|hourly) expectations?\b`,
  String.raw`\b(?:expected|desired|current|target|your) total (?:package|cash)\b`,
  String.raw`^total package(?=\s*(?:$|[*:?(]))|\btotal package expectations?\b`,
);

/** Why this question is never sent to the AI and is left for the user; null: it may go on to the rules and the AI. */
export function leftWhy(f: FillField): LeftWhy | null {
  if (f.cut) return 'cut';
  const aim = aimOf(f);
  if (aim) return aim;
  const c = { ...f, name: f.name && clean(f.name), label: clean(f.label), section: clean(f.section), attrs: clean(f.attrs), options: f.options.map(clean) };
  // The question's own texts, then its options: an option that names a secret does not make the question one.
  const asked = [c.label, c.section, c.attrs, idWords(c.attrs), idWords(c.name ?? '')].join('\n');
  const all = [asked, ...c.options].join('\n');
  if (isSecret({ name: c.name, label: c.label, attrs: asked }) || SECRET.test(asked)) return 'secret';
  if (SIGNATURE.test(all)) return 'signature';
  if (YOURS.test(asked) || asksCitizenship(c.options, clean(c.placeholder ?? ''))) return 'you';
  const loneBox = (c.kind === 'checkbox' && c.options.length <= 1) || (c.kind === 'radio' && c.options.length === 1);
  if (loneBox || CONSENT.test(all)) return 'consent';
  if (isVoluntary(all) || VOLUNTARY.test(all) || VOLUNTARY_SECTION.test(c.section)) return 'voluntary';
  if (isSalary(all) || PAY.test(all)) return 'pay';
  if (classOf(c) === 'section-other') return 'other-person';
  return null;
}

/** A saved question as a field with nothing but its words. */
const asField = (label: string): FillField => ({ id: '', kind: 'text', label, name: null, required: false, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '' });

/** Whether the AI may be given this saved answer: only a question that is the user's own, plain one. */
export const mayTell = (s: SavedAnswer): boolean => !s.secret && leftWhy(asField(s.question)) === null && classOf(asField(clean(s.question))) === 'plain';

const lower = (s: string) => clean(s).toLowerCase();
/** A link as it may be written back: no scheme, "www." or trailing slash. */
const bare = (link: string) => lower(link).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');

/**
 * Whether what the AI wrote for a free-text field holds details it was not asked for (design §3 "Output check"); it is then
 * left. `named` is the id of the saved answer the value was taken from, which never counts. A short value: over 300
 * characters, an unnamed saved answer of 12+, or two of email, phone, link, unnamed saved answer of 8+. An essay: phone,
 * email or an unnamed saved answer of 12+.
 * This limits, it does not prove: a detail reworded or split passes.
 */
export function leaks(value: string, o: { essay: boolean; saved: SavedAnswer[]; named?: number; details: ApplyDetails }): boolean {
  const v = lower(value);
  const named = o.saved.find((s) => s.id === o.named);
  // The answer used by its name, word for word, is what was asked for, whatever else it holds.
  if (named && lower(named.answer) === v) return false;
  const told = new Set(o.saved.map((s) => lower(s.answer)));
  if (named) told.delete(lower(named.answer));
  // The last eight digits, so a country code, a trunk "0" or any separator does not matter; under seven is no phone number.
  const phone = (o.details.phone ?? '').replace(/(?:ext(?:ension|\.)?|x|#)\s*\d+\s*$/i, '').replace(/\D/g, '').slice(-8);
  const hasPhone = phone.length >= 7 && clean(value).replace(/\D/g, '').includes(phone);
  const email = lower(o.details.email ?? '');
  const hasEmail = !!email && v.includes(email);
  const links = [o.details.linkedin, o.details.website].map((l) => bare(l ?? '')).filter(Boolean);
  // A saved answer that is one of the details, or a piece of one ("LinkedIn" of the profile link), is not a second thing.
  const isDetail = (a: string) => [email, ...links].some((d) => d.includes(bare(a))) || (phone.length >= 7 && /^[+\d\s().-]+$/.test(a) && a.replace(/\D/g, '').endsWith(phone));
  const held = [...told].filter((a) => a.length >= 8 && !isDetail(a) && v.includes(a));
  const long = held.some((a) => a.length >= 12);
  if (o.essay) return hasPhone || hasEmail || long;
  // A link that is only the email's domain is the email.
  const rest = email ? v.split(email).join(' ') : v;
  return value.length > 300 || long || +hasPhone + +hasEmail + links.filter((l) => rest.includes(l)).length + held.length >= 2;
}
