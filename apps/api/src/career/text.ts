import { escapeRegExp, normDates, type CareerReadCall, type Head, type SOURCES } from '@jh/shared';

/** A source's text as numbered lines, what of it the AI is sent, and the record's parts built from its reply. */

export type Kind = (typeof SOURCES)[number];
/** The contact values the app knows: none of them is sent to the AI. */
export type Person = { fullName?: string; email?: string; phone?: string; website?: string; linkedin?: string; linkedinName?: string | null };
/** `contact`: per line, whether a contact value was cut from it. `mask`: a text as it may be sent. */
export type SourceText = { kind: Kind; own: string[]; sent: (string | null)[]; withheld: number[]; contact: boolean[]; names: string[]; mask: (s: string) => string };
export type Extract = {
  /** `words`: the tokens of the job's own cited lines. */
  jobs: { head: Head; lines: string[]; skills: string[]; words: string[] }[];
  education: { degree: string; school: string; year: string }[];
  certifications: { name: string; issuer: string; year: string }[];
  summary: string[];
  lists: string[];
  unplaced: string[];
  /** The text's words as `norm` gives them, to tell whether an item's words are still in it. */
  words: string;
};

/** The letters, digits, + and # of a text: how two spellings are compared. */
export const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}+#]/gu, '');
export const tokens = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}+#]+/gu) ?? [];

export const RESUME_HEADINGS = /^(summary|profile|about|objective|experience|work experience|professional experience|employment|employment history|work history|education|skills|technical skills|certifications|areas of expertise|relevant experience|professional summary|career summary|career history|projects|core competencies|key skills|languages|awards):?$/i;
/** LinkedIn's headings above other people, and above the person's own parts. */
const OTHERS = /^(activity|recommendations|who your viewers also viewed|people you may know|people also viewed|more profiles for you|you might like|pages for you)$/i;
const OWN = /^(about|experience|education|licenses & certifications|skills|projects|volunteering|languages|honors & awards)$/i;
const HEADER_LINES = 15;
const YEAR_RANGE = /(19|20)\d{2}\s*(?:[-–—]|to)\s*(?:(?:\p{L}{3,9}\.?|\d{1,2}\/)\s*)?(?:(19|20)\d{2}|(?:present|now|current|today)\b)/iu;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;
const URL_LIKE = /\b(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/|[Ww][Ww][Ww]\.)[^\s|,;]+|\b(?:[\w-]+\.)+(?:com|io|dev|net|org|me|co|ai|app|ca|uk)\/[^\s|,;]*/g;
// ponytail: an international number, or a North American one with its separators; other local shapes are left to the header rule.
// It stops where a year range starts: the dates after a number stay.
const INTL_PHONE = new RegExp(`(?<![\\w+])\\+\\d(?:(?!(?<!\\d)${YEAR_RANGE.source})[\\d ().-]){6,}(?!(?<!\\d)${YEAR_RANGE.source})\\d`, 'giu');
const NA_PHONE = /(?<![\w+])(?:\(\d{3}\) ?|\d{3}[.-])\d{3}[.-]\d{4}(?!\w)/g;
const NAME = /\[name\]/g;
/** A name as it may stand in a line: any space between its parts, and a middle initial. */
const nameRe = (name: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${name.split(/\s+/).map(escapeRegExp).join('\\s+(?:\\p{L}\\.?\\s+)?')}(?![\\p{L}\\p{N}])`, 'giu');

/** The stored number however a line spaces it: all its digits, else its last 10 after a country code. */
function phoneRe(phone: string): RegExp | null {
  const all = phone.replace(/\D/g, '');
  const last = all.slice(-10);
  // Under 7 digits it is no number to look for: a count in a line would be cut.
  if (last.length < 7) return null;
  const gap = '[\\s()./\\-‐-―]*';
  const spaced = (digits: string) => [...digits].join(gap);
  const open = '(?:\\(\\+?|\\+\\(?)?';
  // Without its own code (all its digits), a country code needs a "+": any other number before the phone stays.
  const code = `(?:\\(?\\+\\(?\\d{1,3}${gap})?`;
  // A national form: its trunk 0 or first digits, above the last 10, stand against them.
  return new RegExp(`(?<!\\d)(?:${open}${spaced(all)}|${code}\\(?\\d{0,3}${spaced(last)})(?!\\d)`, 'gu');
}

/** The line without contact values. */
function cut(line: string, exact: string[], phone: RegExp | null): string {
  let out = phone ? line.replace(phone, '') : line;
  for (const v of exact) out = out.replace(new RegExp(escapeRegExp(v), 'giu'), '');
  return out.replace(EMAIL, '').replace(URL_LIKE, '').replace(INTL_PHONE, '').replace(NA_PHONE, '');
}

export function sourceText(text: string, kind: Kind, person: Person): SourceText {
  const own = text.normalize('NFC').split(/[\r\n\u2028\u2029]+/).map((l) => l.trim()).filter(Boolean);
  let names = [person.fullName, person.linkedinName].flatMap((n) => (n?.trim() ? [n.trim().normalize('NFC')] : [])).sort((a, b) => b.length - a.length);
  const first = own[0] ?? '';
  if (!names.length && kind === 'resume' && /^\p{L}[\p{L}'’.-]*( \p{L}[\p{L}'’.-]*){1,3}$/u.test(first) && !RESUME_HEADINGS.test(first)) names = [first];
  // A stored address is matched without its scheme, so the short form on a page is cut too.
  const exact = [person.email, person.phone, person.website, person.linkedin]
    .map((v) => v?.trim().replace(/^https?:\/\/(www\.)?|\/+$/gi, '') ?? '').filter((v) => v.length >= 5);
  const phone = phoneRe(person.phone ?? '');
  const bare = own.map((l) => cut(l, exact, phone));
  const contact = bare.map((l, i) => l !== own[i]);
  const unnamed = (l: string) => names.reduce((out, name) => out.replace(nameRe(name), '[name]'), l);
  const sent: (string | null)[] = bare.map(unnamed);
  const withheld: number[] = [];
  if (kind === 'linkedin') {
    let others = false;
    own.forEach((l, i) => {
      if (OTHERS.test(l)) others = true;
      else if (OWN.test(l)) others = false;
      if (others) sent[i] = null;
    });
  } else {
    const heading = own.findIndex((l) => RESUME_HEADINGS.test(l));
    for (let i = 0; i < Math.min(heading, HEADER_LINES); i++) {
      if (/\d/.test(sent[i] as string) && !YEAR_RANGE.test(own[i])) {
        sent[i] = null;
        withheld.push(i);
      }
    }
  }
  return { kind, own, sent, withheld, contact, names, mask: (s) => unnamed(cut(s, exact, phone)) };
}

/** A reply that does not fit the text: the call is made again. */
export class ReplyRefused extends Error {}
const refuse = (why: string): never => {
  throw new ReplyRefused(why);
};

export const BULLET = /^(?:[•●▪■◦‣⁃∙·]\s*|[*\-–—]\s+)+/;
/** Cited lines as one: a word broken by a "-" at a line's end joins without a space. */
export const join = (lines: string[]) => lines.reduce((all, l) => (!all ? l.replace(BULLET, '') : /\S-$/.test(all) ? all + l : `${all} ${l}`), '');

const has = (cited: Set<string>, value: string) => tokens(value).every((w) => cited.has(w));
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** The date as it is stored; refused when it cannot be read, or when a year or a month of it is not in the cited words. */
function date(value: string, cited: Set<string>): string {
  const out = normDates(value) ?? refuse('a date that cannot be read');
  for (const [, month, year] of out.matchAll(/(?:(\p{L}{3}) )?(\d{4})/gu)) {
    if (!cited.has(year)) refuse('a year that is not in its lines');
    if (!month) continue;
    const i = MONTHS.findIndex((m) => m.startsWith(month.toLowerCase()));
    const forms = [MONTHS[i], month.toLowerCase(), String(i + 1), String(i + 1).padStart(2, '0'), ...(i === 8 ? ['sept'] : [])];
    if (!forms.some((f) => cited.has(f))) refuse('a month that is not in its lines');
  }
  return out;
}

export const ADDRESS = /\b[A-Z]{2}\s+\d{5}\b|\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b|\b\d+\s+(?:\p{Lu}[\p{L}.]*\s+){0,4}(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Drive|Lane|Way|Court)\b/u;
const PHONE_ONLY = /^(?:(?:phone|tel|mobile|cell)\b|[^\p{L}])+$/iu;

/** Whether a resume line the reply cites nowhere is no part of the career: a heading (one in capitals counts when the reply ignores it), a page number, contact or an address. */
function furniture(t: SourceText, i: number, ignored: boolean): boolean {
  const line = t.own[i];
  if (RESUME_HEADINGS.test(line) || /^(page )?\d+( of \d+)?$/i.test(line)) return true;
  const sent = t.sent[i];
  if (sent === null) return ADDRESS.test(line) || PHONE_ONLY.test(line);
  const rest = sent.replace(NAME, '');
  const words = tokens(rest).length;
  return !words || (!/\d/.test(rest) && ((ignored && (tokens(line).length <= 2 || line === line.toUpperCase())) || (t.contact[i] && words <= 2)));
}

/** The source's parts, every word from its own lines. Throws `ReplyRefused` for a reply that does not fit the text. */
export function toExtract(reply: CareerReadCall, t: SourceText): Extract {
  const body = [...reply.jobs.flatMap((j) => [...j.lines.flat(), ...j.skillLines]), ...reply.summary.flat(), ...reply.skillLists.flat()];
  const heads = [...reply.jobs.flatMap((j) => j.head), ...[...reply.education, ...reply.certifications].flatMap((e) => e.at)];
  for (const n of [...body, ...heads, ...reply.ignore]) if (typeof t.sent[n - 1] !== 'string') refuse('a line number that was not sent');
  if (new Set(body).size !== body.length) refuse('a line used twice');
  if (!reply.jobs.length && !reply.education.length && !reply.certifications.length && !reply.summary.length && !reply.skillLists.length) refuse('nothing was found');

  const text = (ns: number[]) => join(ns.map((n) => t.own[n - 1]));
  const texts = (entries: number[][]) => entries.map(text).filter(Boolean);
  const words = (ns: number[]) => new Set(tokens(text(ns)));
  /** The name goes back in for `[name]`, as it stands in the cited lines. */
  const named = (value: string, ns: number[]) => {
    const name = t.names.flatMap((n) => text(ns).match(nameRe(n)) ?? [])[0] ?? t.names[0] ?? '';
    return value.replace(NAME, name).trim();
  };
  /** A value that must be the source's own words. */
  const cited = (value: string, ns: number[]) => {
    const v = named(value, ns);
    return has(words(ns), v) ? v : refuse('a word that is not in its lines');
  };
  /** One that is dropped when it is not. */
  const orNone = (value: string | null, ns: number[]) => (value && has(words(ns), named(value, ns)) ? named(value, ns) : '');

  const jobs = reply.jobs.map((j, i) => {
    // Titles at one employer, listed together, share its line, which a reply may cite for the first of them only.
    const above: number[] = [];
    for (let k = i - 1; k >= 0 && reply.jobs[k].employer === j.employer; k--) above.push(...reply.jobs[k].head);
    const all = [...j.head, ...j.lines.flat(), ...j.skillLines];
    const head = {
      title: cited(j.title, j.head),
      employer: cited(j.employer, [...above, ...j.head]),
      place: orNone(j.place, j.head),
      // An end alone would read as the start.
      dates: j.start ? date([j.start, j.end].filter(Boolean).join(' - '), words(j.head)) : '',
    };
    if (!head.title && !head.employer) refuse('a job with no name');
    return { head, lines: texts(j.lines), skills: j.skills.map((s) => orNone(s, all)).filter(Boolean), words: [...words(all)] };
  });
  const year = (value: string | null, ns: number[]) => /\d{4}$/.exec(date(value ?? '', words(ns)))?.[0] ?? '';
  const education = reply.education.map((e) => ({ degree: cited(e.degree, e.at), school: cited(e.school, e.at), year: year(e.year, e.at) }));
  if (education.some((e) => !e.degree && !e.school)) refuse('education with no name');
  const certifications = reply.certifications.map((c) => ({ name: cited(c.name, c.at), issuer: orNone(c.issuer, c.at), year: year(c.year, c.at) }));
  if (certifications.some((c) => !c.name)) refuse('a certification with no name');

  const used = new Set([...body, ...heads]);
  const ignored = new Set(reply.ignore);
  const unplaced = t.kind === 'resume'
    ? t.own.flatMap((l, i) => ((t.sent[i] !== null || t.withheld.includes(i)) && !used.has(i + 1) && !furniture(t, i, ignored.has(i + 1)) ? [join([l])] : []))
    : [];
  return {
    jobs, education, certifications, summary: texts(reply.summary), lists: texts(reply.skillLists), unplaced,
    words: norm(t.own.filter((_, i) => t.sent[i] !== null).join(' ')),
  };
}
