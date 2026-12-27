import { z } from 'zod';
import { isSystemStatus, type JobSummary } from './schemas';

export const AutoDismiss = z.strictObject({ enabled: z.boolean(), below: z.int().min(1).max(10), quiet: z.boolean() });
export type AutoDismiss = z.infer<typeof AutoDismiss>;

/** True when a score, as shown (one decimal, like ScoreTile), reaches the line. */
export const clearsLine = (score: number | null, below: number): boolean => score !== null && Number(score.toFixed(1)) >= below;

/** True when an idle, scored, decided Inbox job's score as shown (one decimal, like ScoreTile) sits strictly under the line. Anything unrecognised is kept. */
export function belowLine(job: Pick<JobSummary, 'status' | 'archived' | 'progress' | 'score' | 'movedBack' | 'owed'>, s: Pick<AutoDismiss, 'enabled' | 'below'>): boolean {
  return (
    s.enabled &&
    !job.archived &&
    !job.progress &&
    !job.movedBack &&
    !job.owed &&
    job.score !== null &&
    isSystemStatus(job.status) &&
    !clearsLine(job.score, s.below)
  );
}

export const autoDismissNote = (score: number, below: number): string =>
  `Auto-dismissed: fit score ${score.toFixed(1)} is below your line of ${below}.`;
/** The note when the score that follows a research refresh dismissed the job (display text; the Inbox list reads the stored columns). */
export const autoDismissAfterRefreshNote = (score: number, below: number): string =>
  `Auto-dismissed after a research refresh: fit score ${score.toFixed(1)} is below your line of ${below}.`;
