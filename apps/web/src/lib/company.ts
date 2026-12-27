import { endedWord, statusLabel, type Ended, type JobSummary, type Outcome } from '@jh/shared';
import { inFollowUp } from './lists';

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

/** "1 applied, 2 rejected": the states counted, in the order each first comes. */
const stateCounts = (states: readonly string[]) => {
  const counts = new Map<string, number>();
  for (const s of states) counts.set(s, (counts.get(s) ?? 0) + 1);
  return [...counts].map(([k, n]) => `${n} ${k}`).join(', ');
};

/** "2 other jobs: 1 applied, 1 in your Inbox", each job once under its state: the History tab and the row's (i) both say this. */
export function companyCounts(others: readonly CompanyJobState[]): string {
  return `${others.length === 1 ? '1 other job' : `${others.length} other jobs`}: ${stateCounts(others.map(stateOf))}`;
}
const summaryState = (j: JobSummary): CompanyJobState => ({ status: j.status, archived: j.archived, done: { ended: j.ended, outcome: j.outcome, sameCopy: j.sameCopy } });
/** "1 follow-up due, 1 applied, 9 filtered": a company's jobs, each once. */
export const jobCounts = (jobs: readonly JobSummary[], today: string) => {
  const due = jobs.filter((j) => inFollowUp(j, today));
  return stateCounts([...due.map(() => 'follow-up due'), ...jobs.filter((j) => !due.includes(j)).map((j) => stateOf(summaryState(j)))]);
};

/** For each job with another at its company that you did something with (not only waiting in the Inbox): what its (i) says. */
export function companyNotes(jobs: readonly JobSummary[]): Map<number, string> {
  const groups = new Map<string, JobSummary[]>();
  for (const j of jobs) {
    const k = j.companyKey;
    if (k) (groups.get(k) ?? groups.set(k, []).get(k)!).push(j);
  }
  const notes = new Map<number, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const states = group.map(summaryState);
    // ponytail: n squared within one company; a company has a handful of jobs.
    group.forEach((j, i) => {
      const others = states.filter((_, k) => k !== i);
      // A job only the app filtered is no dealing of yours: it is counted, and does not by itself raise the (i).
      if (group.some((o, k) => k !== i && stateOf(states[k]) !== WAITING && !(o.status === 'done' && o.appMoved))) notes.set(j.id, companyCounts(others));
    });
  }
  return notes;
}

/** A finished job's outcome in the app's words, never the stored "Abandoned"; '' where the app put it aside itself. */
export const outcomeWord = (j: { outcome?: Outcome | null; ended?: Ended; appMoved?: boolean }) => (j.outcome !== 'Abandoned' ? (j.outcome ?? '') : j.appMoved ? '' : endedWord(j.ended ?? 'passed'));
