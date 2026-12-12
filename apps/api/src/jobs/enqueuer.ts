import type { ErrorKind, RunKind } from '@jh/shared';
import type { RunRow } from './jobs.service';

export interface Enqueuer {
  /** Returns the new run's id. `intent` 'refresh' re-researches a fresh company record (research only); 'resume' is a match that
   * carries the chain on when it finds no copy (Not the same job). */
  enqueue(jobId: number, kind: RunKind, roundId?: number, intent?: 'refresh' | 'resume'): number;
  /** Supersedes every queued or running run of the job and aborts the live ones (archive). Enqueues nothing. */
  cancelJob(jobId: number): void;
  /** Re-enqueues the steps archive cut (restore). */
  resumeJob(jobId: number): void;
  /** `fn` runs inside the score completion transaction; `score` is this run's, null for an output-less run. */
  onScoreDone(fn: (jobId: number, score: number | null) => void): void;
  state(): { aiPaused?: { kind: ErrorKind; message: string } };
  /** The card's waiting label for a queued run, if a pause or the LinkedIn gap holds it (Ruling R2). */
  waiting(run: RunRow): string | undefined;
}
export const ENQUEUER = Symbol('ENQUEUER');
