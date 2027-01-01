// The questions no AI answers, in either filler (backlog 264). The page is hostile: every text here is its own.
// A leaf: resolve.ts and fill/policy.ts both read it, and it imports neither.
import { isSecret, REQUIRED_MARK } from '@jh/shared/form-scan';
import type { Field } from './extract';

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
const idWords = (s: string) => s.replace(/([a-z0-9])([A-Z])|([A-Z])([A-Z][a-z])/g, '$1$3 $2$4').replace(/[_-]+/g, ' ');

// ponytail: phrase lists in English; an unknown wording passes. Upgrade: add the wording with a row in policy.spec.ts.
// Each text (label, section, attrs, option) is one line, so ^ and $ are the start and end of one of them.
export const words = (...alternatives: string[]): RegExp => new RegExp(alternatives.join('|'), 'im');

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
  String.raw`\bi(?: am|['’]m) consenting\b`,
  String.raw`\btype ["“'‘]?(?:yes|(?:i )?agree|(?:i )?accept|(?:i )?consent)\b`,
  String.raw`\b(?:i|you|we|undersigned),? (?:(?:do|also|hereby|\w+ly) ){0,2}(?:consent|acknowledge|certify|attest|affirm|swear|declare|accept|authori[sz]e)\b`,
  String.raw`\bi (?:hereby )?confirm\b|\byou (?:hereby )?confirm that\b`,
  String.raw`\b(?:i|you) (?:hereby )?(?:have read and )?agree (?:to|that)\b`,
  String.raw`\bi (?:hereby )?agree(?=\s*(?:$|[.,!*]|with the\b))`,
  String.raw`\bdo you (?:consent|agree)(?=\s*(?:$|[?.*:(,]|with the\b))`,
  String.raw`\bi (?:have )?(?:read|understand)\b`,
  String.raw`\bby (?:submitting|clicking|checking|ticking|signing)\b`,
  String.raw`\bplease (?:acknowledge|certify)\b`,
  String.raw`\bconfirm that (?:the|my|all|this|you (?:have )?(?:read|understand|agree))\b`,
  String.raw`\b(?:give|provide|grant)s? (?:us )?(?:your |my )?(?:consent|permission)\b`,
  String.raw`\b(?:may|can|could) we (?:send (?:you )?(?:text|sms)(?: messages?)?|text|sms|contact|message|email|call|keep|retain|store)\b`,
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
  String.raw`\bwaiv(?:e|es|ed|ing|er of)\b.{0,200}\b(?:rights?|jury|trial|claims?)\b|\bjury(?: trial)? waiver\b`,
  String.raw`\b(?:class|collective)(?: (?:and|&) collective)? actions? waiver\b|\bwaiver of (?:class|collective)(?: (?:and|&) collective)? actions?\b`,
  String.raw`\b(?:giv(?:e|es|ing) up|for(?:e)?go(?:es|ing)?|relinquish(?:es|ing)?)\b.{0,40}\b(?:(?:my|your|any) (?:legal )?rights?|rights? to|jury trial|trial by jury)\b`,
  String.raw`\b(?:information|answers|details)(?: (?:above|provided|given|entered|in this application))*(?: (?:is|are))?(?: all)? true (?:and|&) (?:complete|accurate|correct)\b`,
  String.raw`\b(?:keep|retain|store|hold) my (?:personal )?(?:data|details|information|cv|resume|application)\b|^(?:keep|retain|store|hold) your (?:personal )?(?:data|details|information|cv|resume) for \d+ (?:months?|years?)\b`,
  String.raw`^consent\b(?! management (?:platforms?|software|tools?|systems?)\b)|^gdpr\b|\bconsent(?=\s*(?:$|[?.*:(,]))|\bopt[- ]?in(?=\s*$)|\b(?:give|provide|grant)s? (?:\w+ ){1,3}(?:consent|permission) to\b|\b(?:subscribe to|sign up for)\b.{0,40}\b(?:newsletter|alerts|e-?mails|updates)\b|\backnowledge?ment(?=\s*(?:$|[*:?(.]))`,
);
/** Questions only the user answers (coordinator ruling): criminal record, background check, drug test, citizenship, and being 18 or older. */
const YOURS = words(
  String.raw`\bcriminal (?:record|history|offen[cs]es?|convictions?|background)\b|\bfelon(?:y|ies|s)?\b|\bmisdemeanou?rs?\b`,
  String.raw`\barrested\b|\bcriminal charges?\b|\bon (?:parole|probation)\b|\bfound guilty\b|\b(?:u\.? ?s\.? )person(?=\s*(?:$|[?.*:(]|as defined\b))|\blawful permanent resident\b`,
  String.raw`\bconvicted\b|\b(?:felony|unspent|prior) convictions?\b|\bconvictions? (?:of|for|history)\b|^convictions?(?=\s*(?:$|[*:?(]))`,
  String.raw`\bbackground (?:checks?|screen(?:ing)?s?|investigations?)\b(?! (?:vendors?|software|tools?|systems?|platforms?|products?|companies)\b)`,
  String.raw`\b(?:a|undergo|pass) background verification\b`,
  String.raw`\bbackground verification\b(?! (?:or identity )?(?:products?|software|systems?|platforms?|tools?|apis?|services?)\b)`,
  String.raw`\bdrug (?:tests?|testing|screen(?:ing)?s?)\b(?! (?:vendors?|software|tools?|systems?|platforms?|products?|labs?)\b)`,
  String.raw`\bcitizenship\b|\bcitizen status\b|\b(?:u\.? ?s\.?|united states) citizens?\b|\b(?:are you|you are) (?:an? )?(?:\w+ )?citizen\b`,
  ...AGE_ELIGIBILITY,
  String.raw`\bcitizen or (?:permanent )?resident of (?:any of )?(?:the following|these) countries\b`,
  String.raw`\blegal (?:working age|age to work)\b|\bof legal age\b`,
  String.raw`\bminimum age (?:requirements?|to work)\b`,
  String.raw`\b(?:plead|pleaded|pled) (?:guilty|no contest)\b`,
  String.raw`\bif (?:you(?:['’]re| are) )?under (?:the age of )?(?:16|18|21)(?=\s*(?:$|[?.*:(,]|years\b|yrs\b))`,
  String.raw`^under (?:16|18|21)(?=\s*(?:$|[?.*:(,]))`,
);
/** A label that is only the question whether they agree to a background check or drug test: the user's ruling makes it "only you". */
const CHECK = String.raw`(?:(?:a|an|the) )?(?:(?:pre-?(?:employment|hire)|criminal|standard|routine) )?(?:background (?:checks?|screen(?:ing)?s?|investigations?|verification)|drug (?:tests?|testing|screen(?:ing)?s?))`;
const ASKS_CHECK = new RegExp(String.raw`^(?:do|will|would) you (?:consent|agree) to (?:(?:undergo(?:ing)?|take|taking|complete|completing|pass(?:ing)?|submit(?:ting)? to) )?${CHECK}(?: (?:and|or) ${CHECK})?(?: (?:if|as|before|prior to|after|upon|when)(?: (?!and\b)[\p{L}'’-]+)+)?\s*[?.]?[\s*]*$`, 'iu');
/** Terms beside it: then it is a consent after all. */
const TERMS_OF_CHECK = /\b(?:terms?|waiv\w*|releas\w*|certif\w*|disclos\w*|authori[sz]\w*|repay\w*|costs?|polic(?:y|ies)|agreements?|notices?)\b/i;
/** A label that is one relocation question or statement and nothing more: ordinary, not a consent. A place is up to six words; "St." and ending initials ("D.C.") are of it. */
const ASKS_MOVE = /^(?:(?:do|will|would|can) you |i )(?:hereby )?agree to (?:relocat(?:e|ing|ion))(?: to(?: (?!(?:and|or|if|but|then|within|for|with|at|on|under|per|as|in|by|subject|according|pursuant|following|using|forfeit\w*|losing|assuming|despite|without|pay\w*|sign\w*|waiv\w*)\b)(?:st\. )?[\p{L}'’-]+,?){0,6}(?: (?:\p{L}\.){2,})?)?(?: if (?:required|needed|necessary|asked|hired|offered(?: the (?:job|role|position))?))?(?: within (?:\d+|one|two|three|six) (?:days?|weeks?|months?))?(?: for (?:this|the) (?:role|position|job))?\s*[?.]?[\s*]*$/iu;
const TERMS_OF_MOVE = /\b(?:repay\w*|cost(?:s|ing)?|expens(?:e|es|ed|ing)|terms|agreements?|contracts?|reimburs\w*|clawback|offer letter|policy)\b/i;
/** Age eligibility an option may state under a question that does not ("Eligibility"): only in the "of age" / "old" wording,
 * which `isVoluntary` drops from an eligibility phrase. */
const ELIGIBILITY = words(...AGE_ELIGIBILITY);
/** An option that names a citizenship status, and one that names nothing. */
const STATUS = /^(?:(?!yes\b|no\b)[a-z.'’-]+ ){0,6}(?:(?:non-?)?citizen|national|permanent resident|green card holder|refugee|asylee)(?:(?: ?[/,&] ?| (?:or|of|and|by) | ?\().*)?\.?$/i;
const NO_OPTION = /^\W*(?:(?:(?:please )?(?:select|choose)(?: one| an option)?|other|none of the above|prefer not to (?:say|answer))\W*)?$/i;
/** Every real option is a citizenship status: the list asks which one the user holds, whatever the question is called. */
const asksCitizenship = (options: string[], placeholder: string): boolean => {
  const real = options.filter((o) => o !== placeholder && !NO_OPTION.test(o));
  return real.some((o) => /citizen/i.test(o)) && real.every((o) => STATUS.test(o));
};

const PAY = words(
  'salary|compensation|pay expectation|desired pay',
  String.raw`\b(?:expected|desired|current|target|minimum|requested|preferred) (?:(?:hourly|daily|monthly|annual|yearly|base|total) )?(?:pay|rates?(?! limit)|salar(?:y|ies)|compensation|comp|earnings|income)\b`,
  String.raw`\b(?:hourly|daily|day|contract|contractor|freelance|billing|bill)[- ](?:(?:pay|day) )?rates?\b`,
  String.raw`\byour (?:(?:desired|expected|current) )?rates?\b(?! (?:limit|of (?!pay)))`,
  String.raw`^rates?(?=\s*(?:$|[*:?(]))`,
  String.raw`\b(?:pay|rate|salary|compensation) (?:expectations?|requirements?)\b`,
  String.raw`\bpay (?:rates?|range)\b|\brate of pay\b`,
  String.raw`\b(?:what|which) pay\b`,
  String.raw`\b(?:like|looking|hoping|expect(?:ing)?|want) to (?:earn|be paid(?! attention))\b`,
  String.raw`\bhow much (?:money )?(?:(?:do|did) you (?:currently )?(?:make|earn)|(?:are|were) you (?:currently )?(?:making|earning|paid|looking to make))\b`,
  String.raw`\bwhat did you (?:make|earn) (?:last year|in your (?:last|previous|current) (?:role|job|position))(?=\s*(?:$|[?*:(.]))`,
  String.raw`\bhow much do you want(?=\s*(?:$|[?*:(.]|(?:per|an?) (?:hour|year|month|week|day)\b))`,
  String.raw`\b(?:current|annual|desired|expected) (?:annual )?package\b(?! (?:managers?|(?:do )?you maintain)\b)|\brate per hour\b|\bannual income\b|[$£€] ?\d[\d,.]*k?\b.{0,40}\brange\b|\brange\b.{0,40}[$£€] ?\d`,
  String.raw`\bremuneration\b|\bctc\b|\bote\b`,
  String.raw`\blowest (?:offer|amount|figure)\b.{0,30}\b(?:accept|consider|take)\b`,
  String.raw`\bwages?\b(?! (?:and|&) hour\b)`,
  String.raw`\b(?:expected|desired|current|target) (?:base|hourly)(?=\s*(?:$|[*:?(.,]))`,
  String.raw`\b(?:money|base|hourly) expectations?\b`,
  String.raw`\b(?:expected|desired|current|target|your) total (?:package|cash)\b`,
  String.raw`^total package(?=\s*(?:$|[*:?(]))|\btotal package expectations?\b`,
);

/** Serious questions about the person, by topic: answered only when something given states it, never guessed. Each pair is the
 * question's patterns and what a source must name to state that topic. The lookarounds name the everyday wordings that only
 * look like one; a wording not named stays serious. */
const SERIOUS: [asks: RegExp, states: RegExp][] = [
  // the job ending
  [words(
    String.raw`\b(?:been|were you) (?:\w+ )?(?:fired|terminated|dismissed|discharged|let go|laid off|disciplined)\b|\basked to (?:resign|leave)\b|\bforced to resign\b|\bresign(?:ed)?\b.{0,20}\bfired\b|\binvoluntarily\b|\bdisciplinary action\b|\beligible for rehire\b`,
    String.raw`\bterminat(?:ed|ion of) your (?:employment|contract)\b|\bin lieu of (?:being )?(?:terminat|fired|dismiss)`,
    String.raw`\b(?:had|have) (?:your|an?y?) (?:\w+ )?(?:employment|job|contract|employer) terminated?\b|\b(?:being fired|for cause)\b`,
  ), words(String.raw`\b(?:fired|terminat\w*|resign\w*|dismiss\w*|discharg\w*|let go|laid[- ]off|layoffs?|asked to leave|disciplin\w*|rehire|for cause)\b`)],
  // what binds you to someone else
  [words(
    String.raw`(?<!\b(?:negotiat(?:ed?|ing)|draft(?:ed|ing)?|review(?:ed|ing)?|enforc(?:ed?|ing)) )\bnon[- ]?(?:compete|solicit(?:ation)?)\b|\brestrictive covenants?\b|\b(?:bound by|subject to) (?:an? |any )?(?:\w+ )?(?:agreements?|covenants?)\b`,
    String.raw`\b(?:limit|restrict|prevent)s? (?:your ability to work|you from working)\b`,
  ), words(String.raw`\bnon[- ]?(?:compete|solicit\w*)\b|\bcovenants?\b|\b(?:restrict|limit|prevent)\w*\b.{0,40}\bwork`)],
  [words(String.raw`\bnon[- ]?disclosure agreement\b|\bnda with\b|\bunder an nda\b`), words(String.raw`\bnon[- ]?disclosure\b|\bndas?\b`)],
  [words(
    String.raw`\blawsuits?\b|\blitigation\b(?! support\b)|\blegal (?:proceedings?|action)\b|\bdefendant\b|\b(?:been|ever) sued\b|\blegal disputes?\b`,
    String.raw`\b(?:been|are you|were you) (?:\w+ ){0,3}(?:party|plaintiff|named) (?:to|in) (?:an? |any )?legal(?! (?:publications?|journals?|magazines?|director(?:y|ies)|rankings?)\b)`,
  ), words(String.raw`\b(?:lawsuits?|litigation|sued|defendant|legal (?:proceedings?|action|disputes?))\b`)],
  [words(String.raw`\bbankrupt(?:cy)?\b(?! law\b)|\bchapter (?:7|11|13)\b`), words(String.raw`\bbankrupt\w*|\bchapter (?:7|11|13)\b`)],
  [words(
    String.raw`(?<!\b(?:projects?|accounts?|services?) (?:ever )?)\b(?:been|are you|were you) (?:\w+ ){0,3}(?:barred|suspended|excluded|sanctioned|under investigation)\b`,
    String.raw`\bdebarred\b|\bexclusion list\b`,
    String.raw`\blicen[cs]es?\b.{0,20}\b(?:suspended|revoked)\b`,
  ), words(String.raw`\b(?:debar\w*|barred|excluded|exclusion|sanction\w*|suspen\w*|revok\w*|under investigation)\b`)],
  // "willing to obtain" and "eligible for" alone ask what you could hold; beside "do you hold" or "have you", what you do
  [words(
    String.raw`(?<!\b(?:to (?:obtain|get)(?: and maintain)?|eligible for) (?:an? )?(?:\w+ ){0,2})\bclearance\b(?! sales?\b)`,
    String.raw`\b(?:do you (?:\w+ ){0,2}(?:have|hold|possess)|have you|were you|denied)\b.{0,80}\bclearance\b`,
    String.raw`\b(?:active|current|hold|have) (?:an? )?(?:active |current )?ts/sci\b`,
  ), words(String.raw`\bclearance\b|\bts[/ -]sci\b|\bsecret\b`)],
  [words(
    String.raw`\b(?:relatives?|family members?|family|spouse)\b.{0,40}\b(?:work(?:s|ing)?|employed|employees?) (?:at|for|by|here|with|of)\b|\brelated by (?:blood|marriage)\b|\bfamily relationship\b|\bfamily at (?:this|our|the)\b|\brelationship with (?:an?|any) (?:current )?employee\b`,
    String.raw`(?<!\b(?:degree|experience|background|major|coursework|studies) )\brelated to (?:any(?:one| \w+)|an?|current) ?.{0,30}\b(?:at|of|employees?|company|here)\b|\brelatives? (?:at|in)\b|\brelatives? of yours\b`,
  ), words(String.raw`\b(?:relatives?|related (?:to|by)|relationship with|family|spouse)\b`)],
  [words(String.raw`\bconflicts? of interests?\b(?! (?:(?:disclosure|management|reporting|tracking) )?(?:software|systems?|tools?|platforms?)\b)|\binterests?\b.{0,40}\bconflicts? with\b`),
    words(String.raw`\bconflicts? of interests?\b|\binterests?\b.{0,40}\bconflicts?\b`)],
  [words(String.raw`\bvaccin(?:es?|ated|ations?)\b(?! research\b)|\bimmuni[sz]ations?\b|\bcovid\b.{0,12}\b(?:shots?|booster)\b`),
    words(String.raw`\bvaccin\w*|\bimmuni[sz]\w*|\bbooster\b`)],
  [words(
    String.raw`\b(?:do|are) you (?:currently )?(?:a )?(?:smoke|vape|use (?:tobacco|nicotine))\b(?! (?:test|industry)\b)|\bsmoker\b|\bused (?:tobacco|nicotine)\b|\bare you (?:\w+ )?tobacco[- ]free\b|\buse any (?:tobacco|nicotine)\b|\bhave you smoked\b|\btobacco use\b`,
  ), words(String.raw`\b(?:smok\w*|tobacco|nicotine|vap(?:e|es|ing))\b`)],
];
type Texts = Pick<Field, 'label' | 'name' | 'attrs' | 'section'> & { options?: string[]; kind?: Field['kind']; placeholder?: string | null };
/** A text without its required marks, at the end or the front: the patterns start and end where the words do. */
const bare = (s: string) => clean(s).replace(REQUIRED_MARK, '').replace(/^(?:(?:[*✱]|\(required\)) ?)+/i, '');
const read = (f: Texts) => {
  const c = { name: f.name && clean(f.name), label: bare(f.label), section: bare(f.section), attrs: clean(f.attrs), options: (f.options ?? []).map(bare) };
  const own = [c.label, c.attrs, idWords(c.attrs), idWords(c.name ?? '')].join('\n');
  const asked = [c.label, c.section, c.attrs, idWords(c.attrs), idWords(c.name ?? '')].join('\n');
  return { ...c, asked, mine: own, own: [own, ...c.options].join('\n'), all: [asked, ...c.options].join('\n') };
};
type Why = 'secret' | 'signature' | 'you' | 'consent';
const CHOICES: ReadonlySet<string> = new Set(['select', 'radio', 'checkbox', 'buttons', 'combobox']);
/** One checkbox, or a radio with one option. */
export const loneBox = (f: Texts): boolean => (f.kind === 'checkbox' && (f.options?.length ?? 0) <= 1) || (f.kind === 'radio' && f.options?.length === 1);
/** Why no AI answers this field, the first that applies; null: none does. `loose` adds the two weak signs: a consent heading
 * over a field that offers choices (never a text box), and a box alone. */
export function gate(f: Texts, loose: boolean): Why | null {
  const c = read(f);
  if (isSecret({ name: c.name, label: c.label, attrs: c.asked }) || SECRET.test(c.asked)) return 'secret';
  if (SIGNATURE.test(c.all)) return 'signature';
  // Consent words are read before "only you": "I authorize a background check" is a consent, and is never filled from a saved answer.
  const moves = ASKS_MOVE.test(c.label) && !TERMS_OF_MOVE.test(c.own);
  const consent = CONSENT.test(moves ? c.own.replace(/agree to (?=relocat)/gi, '') : c.own);
  // The exception is the label's alone: consent words anywhere else on the field still hold it.
  const attrs = c.attrs.split(c.label).join('');
  const beside = [attrs, idWords(attrs), ...c.options].join('\n'); // not the field's own name
  if (consent && !(ASKS_CHECK.test(c.label) && !TERMS_OF_CHECK.test(c.own) && !CONSENT.test(beside))) return 'consent';
  if (YOURS.test(c.asked) || c.options.some((o) => / (?:of age|old)\b/i.test(o) && ELIGIBILITY.test(o)) || asksCitizenship(c.options, bare(f.placeholder ?? ''))) return 'you';
  if (!loose) return null;
  if ((c.options.length || CHOICES.has(f.kind ?? '')) && CONSENT.test(c.section)) return 'consent';
  if (loneBox(f)) return 'you';
  return null;
}
/** A label that says nothing of its own: what it asks is the heading above it. */
const ASKS_NOTHING = /^(?:if (?:you (?:answered|selected|checked) )?(?:yes|no|so|not|applicable)\b.*|(?:(?:please|provide|give|add|share|tell|us|explain|elaborate|specify|describe|your|the|this|answer|additional|more|any|further|about|in|below|here|why|when|what|or|not|and|happened|details?|information|comments?|explanation|reasons?|circumstances|notes?)\b\W*)+)$/i;
/** For each serious topic the field asks, what a source must name; none: it may be guessed. A heading's topics count only
 * when the field's own texts ask none, and over a long box only when the label itself asks nothing. */
export const seriousTopics = (f: Texts): RegExp[] => {
  const { mine, asked, label } = read(f);
  const of = (text: string) => SERIOUS.filter(([asks]) => asks.test(text)).map(([, states]) => states);
  const own = of(mine);
  return own.length || (f.kind === 'textarea' && !ASKS_NOTHING.test(label)) ? own : of(asked);
};
/** Pay, by any of the field's texts. */
export const isPay = (f: Texts): boolean => PAY.test(read(f).all);
/** A label the reader cut (at 299 and "...") or the server did: what it asks is not all there. */
export const isCut = (f: { cut?: true; label: string }): boolean => !!f.cut || f.label.length >= 300;
/** Every text of the field, cleaned, its options too. */
export const readAll = (f: Texts): string => read(f).all;
/** How many of these are held (consent, signature, only the user's), for the logs. */
export const heldCount = (fields: Texts[]): number => fields.filter((f) => !['secret', null].includes(gate(f, true))).length;
