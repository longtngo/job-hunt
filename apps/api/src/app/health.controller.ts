import { Controller, Get } from '@nestjs/common';
import { LearningService } from '../learning/learning.service';
import { PipelineService } from '../pipeline/pipeline.service';
import { SearchService } from '../search/search.service';
import { ReportReader } from '../skills/report-reader';
import { SHELL } from '../shell/shell-mode';
import { SkillsService } from '../skills/skills.service';
import { COMMIT, VERSION } from '../version';

@Controller('health')
export class HealthController {
  constructor(
    private readonly pipeline: PipelineService,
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
    const busy = inFlightAi > 0 || this.pipeline.hasQueued() || this.search.isRunning() || this.learning.isRunning() || this.skills.working() || this.reader.running();
    // Only the pause kind: its message may hold account text. `apply`: Apply for me is gone; a desktop app from before reads no state at all without it.
    return { ...base, shell: { ...(busy && { busy }), ...(aiPaused && { aiPaused: { kind: aiPaused.kind } }), apply: { queued: 0, running: false, paused: false, enabled: false } } };
  }
}
