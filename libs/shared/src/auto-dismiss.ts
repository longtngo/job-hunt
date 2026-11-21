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
