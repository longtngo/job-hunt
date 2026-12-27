import { endedWord, statusLabel, type JobSummary } from '@jh/shared';
import { fullWake } from '@/features/detail/snooze';
import { jobCounts } from './company';
import { dayLabel } from './follow-up';
import { plural, shortDate } from './format';
import { dueKey, inFollowUp, placeOf, type PlaceContext } from './lists';

/** Is the job one of this company's? (`companyHits` and the heading's link go by the job's own key.) */
export const atCompany = (j: JobSummary, key: string) => j.companyKey === key;

export interface CompanyJobs { name: string; open: JobSummary[]; finished: JobSummary[]; filtered: JobSummary[]; /** Every job, in the order shown. */ ids: number[]; /** What a research run of theirs waits for, while none is running. */ waiting?: string }

const newest = (a: JobSummary, b: JobSummary) => Date.parse(b.statusChangedAt) - Date.parse(a.statusChangedAt) || b.id - a.id;
const nameOf = (jobs: readonly JobSummary[]) => jobs.reduce((a, b) => (b.id > a.id ? b : a)).company ?? '';

/** A company's jobs as its page lists them; null when it has none. `live`: not archived. */
export function companyPage(live: readonly JobSummary[], key: string, ctx: PlaceContext): CompanyJobs | null {
  const jobs = live.filter((j) => atCompany(j, key));
  if (!jobs.length) return null;
  const open = jobs.filter((j) => j.status !== 'done').sort((a, b) => dueKey(a, ctx.today).localeCompare(dueKey(b, ctx.today)) || (b.score ?? -1) - (a.score ?? -1) || b.id - a.id);
  const done = jobs.filter((j) => j.status === 'done').sort(newest);
  const [finished, filtered] = [done.filter((j) => !j.appMoved), done.filter((j) => j.appMoved)];
  // `phase`: only a research run has one.
  const runs = jobs.flatMap((j) => (j.progress?.phase ? [j.progress] : []));
  const waiting = runs.every((p) => p.waiting) ? runs[0]?.waiting : undefined;
  return { name: nameOf(jobs), open, finished, filtered, ...(waiting && { waiting }), ids: [...open, ...finished, ...filtered].map((j) => j.id) };
}

/** Where a job stands and since when, as its row says it. */
export function standing(j: JobSummary, ctx: PlaceContext): { due?: true; text: string } {
  const applied = j.appliedOn ? `applied ${shortDate(j.appliedOn)}` : '';
  const and = (s: string) => [s, applied].filter(Boolean).join(', ');
  const since = shortDate(j.statusChangedAt);
  if (inFollowUp(j, ctx.today)) return { due: true, text: applied ? `, ${applied}` : `, ${j.status === 'ingested' || j.status === 'initialized' ? 'to decide' : statusLabel(j.status).toLowerCase()}` };
  if (j.status === 'done') return { text: and(`${j.sameCopy ? 'Same job as another' : endedWord(j.ended)} ${since}`) };
  const open = openStanding(j, ctx, since, and);
  // A day that has come and is not in Follow up (the job is put off, or with the agent) is not a day to announce.
  return { text: j.followUpOn && j.followUpOn > ctx.today ? `${open}, follow up ${dayLabel(j.followUpOn, false)}` : open };
}

function openStanding(j: JobSummary, ctx: PlaceContext, since: string, and: (s: string) => string): string {
  if (j.status === 'snoozed') return and(j.snoozeUntil ? `Snoozed until ${fullWake(new Date(j.snoozeUntil))}` : 'Snoozed, no wake date');
  if (placeOf(j, ctx) === 'applying') return and('Applying');
  if (j.status === 'ingested' || j.status === 'initialized') return and(`To decide, added ${since}`);
  return j.status === 'applied' ? `Applied ${shortDate(j.appliedOn ?? j.statusChangedAt)}` : and(`${statusLabel(j.status)} ${since}`);
}

export interface CompanyHit { key: string; name: string; n: number; counts: string }
// A letter or number, with any marks on it (an accent may be a mark of its own). A mark alone is no word: an emoji may end in one.
// ponytail: a name written without spaces matches from its start only; a word segmenter if that is ever asked for.
const IN_WORD = /[\p{L}\p{N}]\p{M}*$/u;
const starts = (name: string, q: string) => {
  for (let i = name.indexOf(q); i >= 0; i = name.indexOf(q, i + 1)) if (!IN_WORD.test(name.slice(0, i))) return true;
  return false;
};
/** The companies a search names: 2 jobs or more, a word of the name starting with `q` (trimmed, lower case). Most jobs first. */
export function companyHits(live: readonly JobSummary[], q: string, ctx: PlaceContext): CompanyHit[] {
  const groups = new Map<string, JobSummary[]>();
  for (const j of live) if (j.companyKey) (groups.get(j.companyKey) ?? groups.set(j.companyKey, []).get(j.companyKey)!).push(j);
  // Counted in the page's order, so what is open comes first.
  return [...groups].filter(([, jobs]) => jobs.length > 1 && starts(nameOf(jobs).toLowerCase(), q))
    .map(([key, jobs]) => { const p = companyPage(jobs, key, ctx)!; return { key, name: p.name, n: jobs.length, counts: `${plural(jobs.length, 'job')}: ${jobCounts([...p.open, ...p.finished, ...p.filtered], ctx.today)}` }; })
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}
