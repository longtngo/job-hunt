import type { JobSummary } from '@jh/shared';

// Unscored jobs (no profile yet) sort after every scored one.
export const byScore = (a: JobSummary, b: JobSummary) => (b.score ?? -1) - (a.score ?? -1);

/** The Inbox's groups, shared by the Inbox page and the Board: researched jobs best fit first, jobs waiting for the user, jobs being read, and snoozed jobs (the Board has its own Snoozed column). */
export function inboxGroups(jobs: JobSummary[]) {
  const ready = jobs.filter((j) => j.status === 'ingested').sort(byScore);
  const initial = jobs.filter((j) => j.status === 'initialized');
  // A failed job, or a copy stopped by its flag, is not being worked on; it waits for the user.
  const failed = initial.filter((j) => (j.error || j.stopped) && !j.progress);
  const working = initial.filter((j) => !failed.includes(j));
  // Soonest wake first; a null wake time (a job snoozed under the earlier untimed rules, woken at the next tick) last. Date.parse: offsets differ.
  const at = (j: JobSummary) => (j.snoozeUntil ? Date.parse(j.snoozeUntil) : Number.MAX_SAFE_INTEGER);
  const snoozed = jobs.filter((j) => j.status === 'snoozed').sort((a, b) => at(a) - at(b));
  return { ready, initial, failed, working, snoozed };
}
