import { copy, statusLabel, type FoldedLink, type JobRef, type JobsData, type JobSummary } from '@jh/shared';
import { jobInSentence, shortDate } from '@/lib/format';

/** What names a job in a row or a sentence: a job of the list, or a link folded into one (backlog 289), which the list does not hold. */
export type NamedJob = Pick<JobSummary, 'id' | 'company' | 'companySource' | 'via' | 'url' | 'title' | 'ended'>;
export const linkNamed = (l: FoldedLink): NamedJob => ({ id: l.jobId, company: l.company, companySource: 'post', via: [], url: l.url, title: l.title, ended: l.ended });
export const namedJobs = (data: JobsData): NamedJob[] => [...data.jobs, ...(data.folded ?? []).map(linkNamed)];

/** Where the job a link is folded into stands: "you passed Dec 4", "in Screening". */
export function standingOf(o: JobRef): string {
  const say = copy.folded.standing;
  const last = (kind: JobRef['history'][number]['kind']) => o.history.filter((i) => i.kind === kind).at(-1);
  const archived = last('archived');
  if (o.archived && archived) return say.archived(shortDate(archived.at));
  const done = last('done');
  if (o.status === 'done' && done) {
    const d = shortDate(done.at);
    if (done.closed) return say.closed(d);
    // No ending: the move was the app's own.
    return done.ended ? say[done.ended](d) : say.filtered(d);
  }
  const applied = last('applied');
  if (o.status === 'applied' && applied) return say.applied(shortDate(applied.at));
  return say.in(o.status === 'initialized' || o.status === 'ingested' ? 'To decide' : o.status === 'done' ? 'Finished' : statusLabel(o.status));
}

/** A job a link went to, as a sentence names it: "{title}, {company} ({standing})". */
export const jobAndStanding = (o: JobRef) => `${[o.title, jobInSentence(o)].filter(Boolean).join(', ')} (${standingOf(o)})`;
