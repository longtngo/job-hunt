import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Controller, Get, Inject, NotFoundException, Param, ParseIntPipe, StreamableFile } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { readConfig } from '../config';
import type { DbHandle } from '../db/db';
import { applyRuns } from '../db/schema';
import { DB } from '../db/tokens';
import { storedRun } from '../stored-json';
import { applyRecordOf } from './jobs.service';

/** What is kept of Apply for me (removed, backlog 292): its past runs are only read. */
@Controller('apply/runs')
export class PastRunsController {
  constructor(@Inject(DB) private readonly handle: DbHandle) {}

  private run(id: number) {
    const r = this.handle.db.select().from(applyRuns).where(eq(applyRuns.id, id)).get();
    if (!r) throw new NotFoundException('That run is gone.');
    return r;
  }

  /** The run's job: where an old link to the run goes. */
  @Get(':id') job(@Param('id', ParseIntPipe) id: number) {
    return { jobId: this.run(id).jobId };
  }

  @Get(':id/screenshot') screenshot(@Param('id', ParseIntPipe) id: number) {
    this.run(id);
    try {
      return new StreamableFile(readFileSync(join(readConfig().home, 'apply', `${id}.jpg`)), { type: 'image/jpeg' });
    } catch {
      throw new NotFoundException('That run has no screenshot.');
    }
  }

  /** The record of what was sent (secret values are already "(hidden)"), as a download. */
  @Get(':id/record') record(@Param('id', ParseIntPipe) id: number) {
    const r = storedRun(this.run(id).fieldsJson);
    if (!r) throw new NotFoundException('That run has no record.');
    return new StreamableFile(Buffer.from(JSON.stringify(applyRecordOf(r), null, 2)), { type: 'application/json', disposition: `attachment; filename="application-${id}.json"` });
  }
}
