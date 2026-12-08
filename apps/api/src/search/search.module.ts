import { Module, type OnApplicationBootstrap } from '@nestjs/common';
import { readConfig } from '../config';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { LinkedinBrowser } from '../reader/linkedin-browser';
import { createBuiltinAdapter } from './adapters/builtin';
import { createDiceAdapter } from './adapters/dice';
import { createGreenhouseAdapter } from './adapters/greenhouse';
import { createRemoteokAdapter } from './adapters/remoteok';
import { createWwrAdapter } from './adapters/wwr';
import type { LaneReader } from './adapters/types';
import { realFetch } from './liveness';
import { SearchController } from './search.controller';
import { ADAPTERS, ADAPTER_DEPS, SEARCH_FETCH, SearchService, type AdapterDeps } from './search.service';

// SearchService's own onModuleDestroy stops the timer and aborts the call, ahead of DbModule closing the database (pinned by app.module.spec).
/** The ADAPTER_DEPS value. The fetch AND the lane ride the same gate: under fakeReader (JOB_HUNT_READER=fake,
 * offline mode) both are null, so feed adapters classify offline and lane adapters never drive a real
 * browser (ruling 6; pinned by search.module.spec). The env parameter exists for the same testability
 * readConfig has; the module calls it bare with the injected browser, so DI-time behaviour reads process.env.
 * The lane defaults to null for the offline arms; the ADAPTER_DEPS provider passes the LinkedinBrowser, which
 * structurally satisfies LaneReader (read(url, signal) -> { text }). */
export function adapterDeps(env: NodeJS.ProcessEnv = process.env, lane: LaneReader | null = null): AdapterDeps {
  const offline = readConfig(env).fakeReader;
  return { fetch: offline ? null : globalThis.fetch, lane: offline ? null : lane, now: Date.now };
}

@Module({
  imports: [PipelineModule, JobsModule],
  controllers: [SearchController],
  providers: [
    SearchService,
    { provide: SEARCH_FETCH, useFactory: () => (readConfig().fakeReader ? null : realFetch) },
    // Adapters: RemoteOK JSON + WWR RSS (task 7), Dice + Built In query pages (task 8), Greenhouse lane
    // (task 9). The deps ride the gate (fetch AND lane null under fakeReader): one fetch (adapters apply
    // HTTP_CAP_MS themselves), one lane (the runner serialises lane adapters; the shared laneRead applies
    // LANE_CAP_MS), and the wall clock (the runner only budgets against it). LinkedIn and simplify are NOT
    // registered: the lane reader now returns page anchors too (withLinks, task 9 r1), but live captures
    // showed neither board's search page exposes per-card job URLs - LinkedIn anchors only its
    // auto-selected card (no shadow-root or attribute fallback), simplify's result cards carry no links -
    // so their hits could never carry a valid urlKey. See the task-9 report (fix round 1) for the evidence.
    { provide: ADAPTERS, useFactory: (deps: AdapterDeps) => [createRemoteokAdapter(deps), createWwrAdapter(deps), createDiceAdapter(deps), createBuiltinAdapter(deps), createGreenhouseAdapter(deps)], inject: [ADAPTER_DEPS] },
    { provide: ADAPTER_DEPS, useFactory: (linkedin: LinkedinBrowser) => adapterDeps(process.env, linkedin), inject: [LinkedinBrowser] },
  ],
})
export class SearchModule implements OnApplicationBootstrap {
  constructor(private readonly search: SearchService) {}

  onApplicationBootstrap(): void {
    this.search.startTimer();
  }
}
