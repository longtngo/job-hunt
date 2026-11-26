import { z } from 'zod';
import { isSystemStatus, type JobSummary } from './schemas';

export const AutoDismiss = z.strictObject({ enabled: z.boolean(), below: z.int().min(1).max(10) });
export type AutoDismiss = z.infer<typeof AutoDismiss>;

/** True when an idle, scored Inbox job's score as shown (one decimal, like ScoreTile) sits strictly under the line. Anything unrecognised is kept. */
export function belowLine(job: Pick<JobSummary, 'status' | 'archived' | 'progress' | 'score'>, s: AutoDismiss): boolean {
  return (
    s.enabled &&
    !job.archived &&
    !job.progress &&
    job.score !== null &&
    isSystemStatus(job.status) &&
    Number(job.score.toFixed(1)) < s.below
  );
}

export const autoDismissNote = (score: number, below: number): string =>
  `Auto-dismissed: fit score ${score.toFixed(1)} is below your line of ${below}.`;
/** The note when the score that follows a research refresh dismissed the job; the list reads score and line back from it (refreshDismissed). */
export const autoDismissAfterRefreshNote = (score: number, below: number): string =>
  `Auto-dismissed after a research refresh: fit score ${score.toFixed(1)} is below your line of ${below}.`;
/** autoDismissAfterRefreshNote's text, anchored: any other note (a user's own, the plain auto-dismiss) is not a refresh dismissal. */
const REFRESH_NOTE = /^Auto-dismissed after a research refresh: fit score (\d+\.\d) is below your line of (\d+)\.$/;
/** The score and line an autoDismissAfterRefreshNote carries; null for any other note. */
export function readRefreshNote(note: string | null): { score: number; below: number } | null {
  const m = note?.match(REFRESH_NOTE);
  return m ? { score: Number(m[1]), below: Number(m[2]) } : null;
}
