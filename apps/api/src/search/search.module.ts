import { Module, type OnApplicationBootstrap } from '@nestjs/common';
import { readConfig } from '../config';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { LinkedinBrowser } from '../reader/linkedin-browser';
import { createBuiltinAdapter } from './adapters/builtin';
import { createDiceAdapter } from './adapters/dice';
import { createLinkedinAdapter } from './adapters/linkedin';
import { createRemoteokAdapter } from './adapters/remoteok';
import { createJobicyAdapter } from './adapters/jobicy';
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
  exports: [SearchService, SEARCH_FETCH], // the still-open check reads the same gate
  providers: [
    SearchService,
    { provide: SEARCH_FETCH, useFactory: () => (readConfig().fakeReader ? null : realFetch) },
    // Adapters: LinkedIn lane (first), RemoteOK JSON + WWR RSS, Dice + Built In query pages, Jobicy JSON. The deps ride
    // the gate (fetch AND lane null under fakeReader): one fetch (adapters apply HTTP_CAP_MS themselves), one lane (the
    // runner serialises lane adapters; the shared laneRead applies LANE_CAP_MS), and the wall clock (the runner only
    // budgets against it). LinkedIn is built (2026-12-11): the search's own first query, f_TPR-windowed, read as result
    // cards through the logged-in lane; premises and ceilings in ~/reports/job-hunt/2026-12/2026-12-11/2026-12-11-linkedin-adapter-design.md.
    // simplify is NOT registered (DO NOT BUILD): its result cards render as buttons with no href, so only the auto-selected
    // job is URL-reachable. Greenhouse is NOT registered either (backlog 266): its probe classifier could never answer
    // true, so every run stored a no-session entry and the page told the user to check a login that was never the cause.
    // The site goes to the AI prompt instead. Register one only with a lane that holds a Greenhouse session and a pinned
    // results shape.
    { provide: ADAPTERS, useFactory: (deps: AdapterDeps) => [createLinkedinAdapter(deps), createRemoteokAdapter(deps), createWwrAdapter(deps), createDiceAdapter(deps), createBuiltinAdapter(deps), createJobicyAdapter(deps)], inject: [ADAPTER_DEPS] },
    { provide: ADAPTER_DEPS, useFactory: (linkedin: LinkedinBrowser) => adapterDeps(process.env, linkedin), inject: [LinkedinBrowser] },
  ],
})
export class SearchModule implements OnApplicationBootstrap {
  constructor(private readonly search: SearchService) {}

  onApplicationBootstrap(): void {
    this.search.startTimer();
  }
}
