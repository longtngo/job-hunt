import type { JobSummary } from '@jh/shared';

// Unscored jobs (no profile yet) sort after every scored one.
export const byScore = (a: JobSummary, b: JobSummary) => (b.score ?? -1) - (a.score ?? -1);

/** The Inbox's groups, shared by the Inbox page and the Board: researched jobs best fit first, jobs waiting for the user, and jobs being read. */
export function inboxGroups(jobs: JobSummary[]) {
  const ready = jobs.filter((j) => j.status === 'ingested').sort(byScore);
  const initial = jobs.filter((j) => j.status === 'initialized');
  // A failed job, or a possible duplicate of a job already on the board, is not being worked on; it waits for the user.
  const failed = initial.filter((j) => (j.error || j.duplicateOf) && !j.progress);
  const working = initial.filter((j) => !failed.includes(j));
  return { ready, initial, failed, working };
}
