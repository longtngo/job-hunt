import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Round, RoundInput, RoundPatch } from '@jh/shared';
import { eq, max } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { jobs, rounds } from '../db/schema';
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
      if (BEFORE_INTERVIEWING.includes(job.status)) this.jobsSvc.setStatus(jobId, 'interviewing', 'user');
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

  research(id: number): { runId: number } {
    return { runId: this.enqueuer.enqueue(this.round(id).jobId, 'round', id) };
  }
}
