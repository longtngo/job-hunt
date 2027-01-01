import { z } from 'zod';
import { LINKEDIN_MAX } from './profile';

/** The career record: the person's jobs, lines, education and certifications, merged from the resume and LinkedIn. */

export const SOURCES = ['resume', 'linkedin'] as const;
export const Source = z.enum([...SOURCES, 'you']);
export type Source = z.infer<typeof Source>;
/** `out`: a LinkedIn thing the person left out; `removed`: taken out of the record by the person. */
export const ItemStatus = z.enum(['in', 'ask', 'out', 'removed']);
export type ItemStatus = z.infer<typeof ItemStatus>;
export const OnResume = z.enum(['new', 'yes', 'gone']);
export type OnResume = z.infer<typeof OnResume>;

export const FIELDS = ['title', 'employer', 'place', 'dates'] as const;
/** The fields a difference is asked about: employer and place spellings never are. */
export const ASKED = ['title', 'dates'] as const;
export type Field = (typeof FIELDS)[number];
export type Asked = (typeof ASKED)[number];

export const Head = z.object({ title: z.string(), employer: z.string(), place: z.string(), dates: z.string() });
export type Head = z.infer<typeof Head>;
/** `saw`: what each source said when the value was picked; a source that says something else later is asked about. */
export const CareerPick = z.object({ by: Source, value: z.string(), at: z.number(), saw: z.object({ resume: z.string().optional(), linkedin: z.string().optional() }) });
export type CareerPick = z.infer<typeof CareerPick>;

const item = { id: z.string(), source: Source, status: ItemStatus, onResume: OnResume.optional() };
/** `src`: the source's words; `text`: the person's. `adds`: set on a LinkedIn line that was asked on its own.
 * `off`: confirmed and kept, but not printed on the general resume (backlog 248). */
export const Line = z.object({ ...item, src: z.string(), text: z.string(), adds: z.string().optional(), off: z.literal(true).optional() });
export type Line = z.infer<typeof Line>;
export const Job = z.object({
  ...item,
  heads: z.object({ resume: Head.optional(), linkedin: Head.optional() }),
  picks: z.object({ title: CareerPick.optional(), employer: CareerPick.optional(), place: CareerPick.optional(), dates: CareerPick.optional() }),
  lines: z.array(Line),
  skills: z.array(z.string()),
});
export type Job = z.infer<typeof Job>;
export const Study = z.object({ ...item, degree: z.string(), school: z.string(), year: z.string() });
export type Study = z.infer<typeof Study>;
export const Cert = z.object({ ...item, name: z.string(), issuer: z.string(), year: z.string(), edited: z.boolean().optional() });
export type Cert = z.infer<typeof Cert>;
export const Career = z.object({
  /** The number of the next id: ids are never reused. */
  next: z.number(),
  jobs: z.array(Job),
  education: z.array(Study),
  certifications: z.array(Cert),
  summary: z.array(Line),
  lists: z.array(Line),
  unplaced: z.array(Line),
  /** LinkedIn's lines that say what the record says, by job and the words' letters and digits: judged once, while LinkedIn keeps them. */
  known: z.array(z.string()),
  news: z.number().nullable(),
});
export type Career = z.infer<typeof Career>;
export const emptyCareer = (): Career => ({ next: 1, jobs: [], education: [], certifications: [], summary: [], lists: [], unplaced: [], known: [], news: null });

const lines = z.array(z.array(z.number()));
const numbers = z.array(z.number());
/** The AI's reading of one source: line numbers, and only the few words a number cannot give. */
export const CareerReadCall = z.object({
  jobs: z.array(z.object({
    title: z.string(), employer: z.string(), place: z.string().nullable(), start: z.string().nullable(), end: z.string().nullable(),
    head: numbers, lines, skillLines: numbers, skills: z.array(z.string()),
  })),
  education: z.array(z.object({ degree: z.string(), school: z.string(), year: z.string().nullable(), at: numbers })),
  certifications: z.array(z.object({ name: z.string(), issuer: z.string().nullable(), year: z.string().nullable(), at: numbers })),
  summary: lines,
  skillLists: lines,
  ignore: numbers,
});
export type CareerReadCall = z.infer<typeof CareerReadCall>;

export const CareerCompareCall = z.object({
  pairs: z.array(z.object({ new: z.string(), old: z.string() })),
  lines: z.array(z.object({ line: z.string(), says: z.enum(['same', 'more', 'new']), old: z.string().nullable(), adds: z.string() })),
});
export type CareerCompareCall = z.infer<typeof CareerCompareCall>;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** One end of a date range as `May 2026` or `2026`, with its first and last month counted from year 0. */
function dateEnd(text: string) {
  const [, word, year] = /^(?:([a-z]+)\.?,? )?((?:19|20)\d{2})$/i.exec(text) ?? [];
  if (!year) return null;
  if (!word) return { text: year, from: +year * 12, to: +year * 12 + 11 };
  const w = word.toLowerCase();
  const m = w === 'sept' ? 8 : MONTHS.findIndex((name) => name === w || name.slice(0, 3) === w);
  if (m < 0) return null;
  const short = MONTHS[m].slice(0, 3);
  return { text: `${short[0].toUpperCase()}${short.slice(1)} ${year}`, from: +year * 12 + m, to: +year * 12 + m };
}

/** `may 2026 – december 2026` as `May 2026 - Dec 2026`; '' for blank text; null for an unknown word, a reversed range or anything unreadable. */
export function normDates(text: string): string | null {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!t) return '';
  const [first, last, ...more] = t.split(/ ?(?:[-–—]|\bto\b) ?/i);
  const start = dateEnd(first);
  if (!start || more.length) return null;
  if (last === undefined) return start.text;
  if (/^(present|now|today|current)$/i.test(last)) return `${start.text} - Present`;
  const end = dateEnd(last);
  return end && start.from <= end.to ? `${start.text} - ${end.text}` : null;
}

const Id = z.string().max(40);
const Short = z.string().trim().max(200);
const Text = z.string().trim().max(2000);
/** What a reading stored, which an Undo writes back as it was: no trim, and room for a line joined from many. */
const Read = z.string().max(LINKEDIN_MAX);
const Value = z.string().max(2000);
/** An item's own fields, as an Undo compares and writes them; `box`: where a line is (a job's id or a list's name). */
export const ItemState = z.object({
  ...item, id: Id,
  src: Read.optional(), text: Read.optional(), adds: Read.optional(), box: Id.optional(),
  skills: z.array(z.string().max(200)).max(500).optional(), off: z.literal(true).optional(),
  degree: Value.optional(), school: Value.optional(), year: z.string().max(200).optional(),
  name: Value.optional(), issuer: Value.optional(), edited: z.boolean().optional(),
});
export type ItemState = z.infer<typeof ItemState>;
export const CareerPatch = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pick'), job: z.string(), field: z.enum(FIELDS), was: CareerPick.nullable(), now: CareerPick.nullable() }),
  z.object({ kind: z.literal('item'), id: z.string(), was: ItemState, now: ItemState }),
]);
export type CareerPatch = z.infer<typeof CareerPatch>;

export const Choice = z.enum(['resume', 'linkedin', 'mine', 'add', 'skip']);
export type Choice = z.infer<typeof Choice>;
export const CareerEdit = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('answer'), answers: z.record(Id, z.union([Choice, z.strictObject({ value: Short })])) }),
  z.strictObject({ op: z.literal('job'), id: Id, set: z.strictObject({ title: Short, employer: Short, place: Short, dates: Short }).partial() }),
  z.strictObject({ op: z.literal('line'), id: Id, text: Text }),
  z.strictObject({ op: z.literal('addLine'), job: Id, text: Text }),
  z.strictObject({ op: z.literal('remove'), id: Id }),
  z.strictObject({ op: z.literal('cert'), id: Id.nullable(), name: Short, issuer: Short, year: Short }),
  z.strictObject({ op: z.literal('place'), id: Id, to: Id }),
  z.strictObject({ op: z.literal('seen') }),
  z.strictObject({ op: z.literal('undo'), patches: z.array(CareerPatch).max(5000) }),
]);
export type CareerEdit = z.infer<typeof CareerEdit>;

/** The API's replies. */
export type CareerQuestion = {
  id: string;
  kind: 'field' | 'job' | 'line' | 'education' | 'certification';
  open: boolean;
  job?: { id: string; title: string; employer: string };
  field?: Asked;
  options: { choice: Choice; value: string; at: number | null }[];
  recommended: Choice;
  why: string;
  detail?: { title: string; employer: string; dates: string; place: string; lines: string[] };
  text?: string;
  picked: Choice | 'you' | null;
  value: string | null;
};
export type LineView = { id: string; text: string; source: Source; onResume?: OnResume; off?: true };
export type JobView = Head & { id: string; source: Source; onResume?: OnResume; lines: LineView[]; skills: string[] };
export type CareerView = {
  on: boolean;
  state: 'none' | 'running' | 'done' | 'failed' | 'stopped';
  error: string | null;
  reading: (typeof SOURCES)[number][];
  resume: { at: number | null } | null;
  linkedin: { at: number | null; older: boolean } | null;
  questions: CareerQuestion[];
  career: { jobs: JobView[]; education: Study[]; certifications: Cert[]; summary: LineView[]; lists: LineView[] } | null;
  unplaced: LineView[];
  news: number | null;
  added: number;
  gone: number;
};
