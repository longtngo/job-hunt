import type { ClosedReason, ErrorKind, Look, RunKind } from '@jh/shared';
import type { DbHandle } from '../db/db';
import type { RunRow } from './jobs.service';

export interface Enqueuer {
  /** Returns the new run's id. `intent` 'refresh' re-researches a fresh company record (research only); 'resume' is a match from
   * before backlog 200: nothing queues a new one, restore re-queues a cut one. */
  enqueue(jobId: number, kind: RunKind, roundId?: number, intent?: 'refresh' | 'resume'): number;
  /** Writes `duplicate_of` for an exact copy and queues a `match` judging that original (not for a hand-added job). */
  flagExact(tx: Pick<DbHandle['db'], 'update'>, jobId: number, original: number): void;
  /** Supersedes every queued or running run of the job and aborts the live ones (archive). Enqueues nothing. */
  cancelJob(jobId: number): void;
  /** Re-enqueues the steps archive cut (restore). */
  resumeJob(jobId: number): void;
  /** `fn` runs inside the score completion transaction; `score` is this run's, null for an output-less run. */
  onScoreDone(fn: (jobId: number, score: number | null) => void): void;
  /** `fn` runs inside the match completion transaction when the judge was sure enough that the job is a copy: it moves the job to Done. */
  onDupMove(fn: (jobId: number, runId: number) => void): void;
  /** `fn` runs inside the match completion transaction when nothing is left to ask and every step already ran: the job goes to the Inbox. */
  onCarried(fn: (jobId: number) => void): void;
  /** `fn` runs inside the read completion transaction when the page said the post is closed; true when it moved the job, and then no step follows. */
  onReadClosed(fn: (jobId: number, reason: ClosedReason) => boolean): void;
  state(): { aiPaused?: { kind: ErrorKind; message: string } };
  /** The looks of a running match with the verdicts so far; undefined when none is running. */
  progress(runId: number): Look[] | undefined;
  /** The card's waiting label for a queued run, if a pause or the LinkedIn gap holds it (Ruling R2). */
  waiting(run: RunRow): string | undefined;
}
export const ENQUEUER = Symbol('ENQUEUER');
