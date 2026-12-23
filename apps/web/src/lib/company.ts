import { bareName, companyKey, endedWord, rejectName, statusLabel, type Ended, type JobSummary, type Outcome } from '@jh/shared';

/** What the other jobs at a company are counted by: where each is now, and how a finished one ended. */
export interface CompanyJobState {
  status: JobSummary['status']; archived: boolean;
  /** The move that left it Done. */
  done?: { ended?: Ended; outcome?: Outcome | null; sameCopy?: true; byAi?: true };
}

const WAITING = 'in your Inbox';
const stateOf = ({ status, archived, done }: CompanyJobState) => {
  if (archived) return 'archived';
  if (status === 'initialized' || status === 'ingested') return WAITING;
  if (status !== 'done') return statusLabel(status).toLowerCase();
  if (done?.sameCopy) return 'same job';
  // An older API sends no `ended`: its outcome still says Rejected or Accepted. None: the app put the job aside.
  const ended = done && !done.byAi ? (done.ended ?? (done.outcome === 'Rejected' ? 'rejected' : done.outcome === 'Accepted' ? 'accepted' : undefined)) : undefined;
  return endedWord(ended).toLowerCase();
};

/** "2 other jobs: 1 applied, 1 in your Inbox", each job once under its state: the History tab and the row's (i) both say this. */
export function companyCounts(others: readonly CompanyJobState[]): string {
  const counts = new Map<string, number>();
  for (const s of others.map(stateOf)) counts.set(s, (counts.get(s) ?? 0) + 1);
  return `${others.length === 1 ? '1 other job' : `${others.length} other jobs`}: ${[...counts].map(([k, n]) => `${n} ${k}`).join(', ')}`;
}

// ponytail: the list has each job's shown name, not the server's company key, so an employer named only by a poster's post may be
// grouped here and not in History. Upgrade path: a companyKey on JobSummary.
const keyOf = (j: JobSummary) => {
  if (!j.company || (j.companySource !== 'client' && j.companySource !== 'post')) return null;
  const bare = bareName(j.company);
  return bare && !rejectName(bare, [], true) ? companyKey(bare) || null : null;
};

/** For each job with another at its company that you did something with (not only waiting in the Inbox): what its (i) says. */
export function companyNotes(jobs: readonly JobSummary[]): Map<number, string> {
  const groups = new Map<string, JobSummary[]>();
  for (const j of jobs) {
    const k = keyOf(j);
    if (k) (groups.get(k) ?? groups.set(k, []).get(k)!).push(j);
  }
  const state = (j: JobSummary): CompanyJobState => ({ status: j.status, archived: j.archived, done: { ended: j.ended, outcome: j.outcome, sameCopy: j.sameCopy } });
  const notes = new Map<number, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const states = group.map(state);
    // ponytail: n squared within one company; a company has a handful of jobs.
    group.forEach((j, i) => {
      const others = states.filter((_, k) => k !== i);
      if (others.some((o) => stateOf(o) !== WAITING)) notes.set(j.id, companyCounts(others));
    });
  }
  return notes;
}
