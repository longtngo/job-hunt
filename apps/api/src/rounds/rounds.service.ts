import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Round, RoundInput, RoundPatch } from '@jh/shared';
import { and, asc, eq, inArray, max } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { jobs, rounds, runs } from '../db/schema';
import { DB } from '../db/tokens';
import { ENQUEUER, type Enqueuer } from '../jobs/enqueuer';
import { JobsService } from '../jobs/jobs.service';
import { toRound } from './to-round';

type Row = typeof rounds.$inferSelect;
/** Statuses that come before Interviewing; a round added in one of them moves the job. Listed positively: an unknown status never moves. */
const BEFORE_INTERVIEWING = ['initialized', 'ingested', 'applied', 'screening'];

@Injectable()
export class RoundsService {
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(ENQUEUER) private readonly enqueuer: Enqueuer,
    private readonly jobsSvc: JobsService,
  ) {}

  private get db() {
    return this.handle.db;
  }

  private round(id: number): Row {
    const r = this.db.select().from(rounds).where(eq(rounds.id, id)).get();
    if (!r) throw new NotFoundException(`Round ${id} not found`);
    return r;
  }

  add(jobId: number, b: RoundInput): Round {
    // One transaction: the round and the status move land together or not at all.
    return this.db.transaction((tx) => {
      const job = tx.select().from(jobs).where(eq(jobs.id, jobId)).get();
      if (!job) throw new NotFoundException(`Job ${jobId} not found`);
      const n = (tx.select({ m: max(rounds.n) }).from(rounds).where(eq(rounds.jobId, jobId)).get()?.m ?? 0) + 1;
      const row = tx
        .insert(rounds)
        .values({
          jobId, n, kind: b.kind, scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : null,
          peopleJson: JSON.stringify(b.people), notes: b.notes ?? null,
        })
        .returning()
        .get();
      if (BEFORE_INTERVIEWING.includes(job.status)) this.jobsSvc.setStatus(jobId, 'interviewing', 'user', { keepFollowUp: true });
      return toRound(row);
    });
  }

  patch(id: number, p: RoundPatch): Round {
    const set: Partial<Row> = {};
    if (p.kind !== undefined) set.kind = p.kind;
    if (p.scheduledAt !== undefined) set.scheduledAt = p.scheduledAt ? new Date(p.scheduledAt) : null;
    if (p.people !== undefined) set.peopleJson = JSON.stringify(p.people);
    if (p.notes !== undefined) set.notes = p.notes;
    if (p.outcome !== undefined) set.outcome = p.outcome;
    this.round(id);
    if (Object.keys(set).length) this.db.update(rounds).set(set).where(eq(rounds.id, id)).run();
    return toRound(this.round(id));
  }

  /** Deletes the round with its research runs (they reference it). Refused while one is queued or running: the pipeline holds it.
   * The job's other rounds are renumbered 1..N in order, so the next one added is N+1. */
  remove(id: number): void {
    this.db.transaction((tx) => {
      const { jobId } = this.round(id);
      const live = tx.select({ id: runs.id }).from(runs).where(and(eq(runs.roundId, id), inArray(runs.state, ['queued', 'running']))).get();
      if (live) throw new ConflictException('Research for this round is still running. Delete it once that finishes.');
      tx.delete(runs).where(eq(runs.roundId, id)).run();
      tx.delete(rounds).where(eq(rounds.id, id)).run();
      tx.select({ id: rounds.id, n: rounds.n }).from(rounds).where(eq(rounds.jobId, jobId)).orderBy(asc(rounds.n)).all()
        .forEach((r, i) => { if (r.n !== i + 1) tx.update(rounds).set({ n: i + 1 }).where(eq(rounds.id, r.id)).run(); });
    });
  }

  research(id: number): { runId: number } {
    const { jobId } = this.round(id);
    if (this.jobsSvc.job(jobId).archivedAt) throw new BadRequestException('Restore the job first'); // an archived job takes no AI slot
    return { runId: this.enqueuer.enqueue(jobId, 'round', id) };
  }
}
