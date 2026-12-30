import type { ApplyData } from '@jh/shared';
import { Controller, Get } from '@nestjs/common';
import { ApplyService } from '../apply/apply.service';
import { LearningService } from '../learning/learning.service';
import { PipelineService } from '../pipeline/pipeline.service';
import { SearchService } from '../search/search.service';
import { ReportReader } from '../skills/report-reader';
import { SHELL } from '../shell/shell-mode';
import { SkillsService } from '../skills/skills.service';
import { COMMIT, VERSION } from '../version';

const WORKING = ['starting', 'running', 'submitting'];

/** The Apply agent is acting: a slot run starting, running or submitting, or a queued run the tick could start now (queue unpaused, no sign-in holding the browser, not held by a "Did it go through?"). A run waiting on the user is idle, except a stopped one whose keep-open close timer is pending: the queue advances by itself when it fires. */
const applyWorking = ({ now, queue, paused, signIn, closing }: ApplyData): boolean => {
  const startable = !paused && !signIn && queue.some((q) => !q.heldBy);
  return now ? WORKING.includes(now.state) || (now.state === 'stopped' && closing === true && startable) : startable;
};

@Controller('health')
export class HealthController {
  constructor(
    private readonly pipeline: PipelineService,
    private readonly apply: ApplyService,
    private readonly search: SearchService,
    private readonly learning: LearningService,
    private readonly skills: SkillsService,
    private readonly reader: ReportReader,
  ) {}

  @Get()
  health() {
    const base = { ok: true, version: VERSION, commit: COMMIT };
    if (!SHELL) return base;
    const { aiPaused, inFlightAi } = this.pipeline.state();
    // The agent is working (waiting on the user is idle): the shell holds the OS awake. A queued pipeline run counts too: a LinkedIn read waits 30-90 s between pages with no claim in flight.
    const apply = this.apply.summary();
    const busy = inFlightAi > 0 || this.pipeline.hasQueued() || applyWorking(apply) || this.search.isRunning() || this.learning.isRunning() || this.skills.working() || this.reader.running();
    const { queue, now, paused, enabled } = apply;
    // Only the pause kind: its message may hold account text.
    return { ...base, shell: { ...(busy && { busy }), ...(aiPaused && { aiPaused: { kind: aiPaused.kind } }), apply: { queued: queue.length, running: now != null, paused, enabled } } };
  }
}
