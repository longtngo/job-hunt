import { daysBetween, type JobSummary } from '@jh/shared';

/** A stored follow-up day (YYYY-MM-DD) as words: `Wed, Nov 25`, or `Nov 25` without the weekday. Built from local parts so no timezone
 * shifts the day. */
export const dayLabel = (iso: string, weekday = true) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { ...(weekday && { weekday: 'short' }), month: 'short', day: 'numeric' });
};

/** `Due today`, `3 days overdue`, or null for a later day; `today` is the browser's calendar day. */
export const dueLabel = (on: string, today: string) => {
  const late = daysBetween(on, today);
  return late < 0 ? null : late === 0 ? 'Due today' : `${late} ${late === 1 ? 'day' : 'days'} overdue`;
};

/** The jobs to follow up on now: a date of today or earlier, not archived, not Done; oldest date first. */
export const upNext = (jobs: JobSummary[], today: string) =>
  jobs
    .filter((j) => j.followUpOn && j.followUpOn <= today && !j.archived && j.status !== 'done')
    .sort((a, b) => (a.followUpOn ?? '').localeCompare(b.followUpOn ?? ''));
