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
    // Adapters: RemoteOK JSON + WWR RSS (task 7), Dice + Built In query pages (task 8), Greenhouse lane (task 9). The
    // deps ride the gate (fetch AND lane null under fakeReader): one fetch (adapters apply HTTP_CAP_MS themselves), one
    // lane (the runner serialises lane adapters; the shared laneRead applies LANE_CAP_MS), and the wall clock (the
    // runner only budgets against it). LinkedIn and simplify are NOT registered: the lane reader now returns page
    // anchors too (withLinks, task 9 r1), but neither board's RESULT cards expose a URL for more than one. Re-probed
    // 2026-12-10 read-only in real Chrome (verdict + captures under ~/reports/job-hunt/2026-12/2026-12-10/run-files/).
    // LinkedIn is BLOCKED, not rejected: anonymous search answers 429 to the guest homepage, then 999 to a sign-up
    // authwall; the logged-in profile is off-limits to this probe (the lane's profile held li_at on 2026-12-07;
    // sessionOf checks cookie PRESENCE, not validity); and
    // ~/reports/job-hunt/2026-12/2026-12-07/run-files/task9-probes/linkedin-r86400-links.links.json carries 1 job id
    // across 213 anchors - the auto-selected card on a page the same capture's .txt reports as "99+ results". The
    // embedded-state scan ran on a second load of that URL (linkedin-shadowprobe.json, 216 anchors, not the 213-anchor
    // links.json load): job/urn/entity-named attributes, card-like classes and the one shadow root present (no anchor
    // inside it), but not script payloads; the 2026-12-10 re-probe did scan those and found no job-bearing embedded
    // state in the payloads it read (ld+json 0, numeric job ids [] on all four captures), with two limits: of the 27
    // window globals on the two simplify captures, only __NEXT_DATA__ had its content read - the probe recorded that
    // 184 B blob whole in scripts (head is 184 chars, under its 200-char cap) - and the blob is present with pageProps
    // and query empty (9 keys) rather than absent. On LinkedIn only the 429 and the 999 authwall were reachable.
    // simplify is DO NOT BUILD: its 23 result cards render as buttons with data-job-target and an aria-label, none with
    // an href, and all 23 carry only a company-logo uuid in the <img src>. The page's 4 job uuids sit outside the
    // result list: the auto-selected job's, in the detail panel (deep-linkable via ?job=, and urlKey accepts it) and 3
    // in the company panel's "Recently Posted Jobs" rail (/p/<uuid>/<slug>, rotating between captures; that company's
    // other openings, not search results). Of the RESULTS only the auto-selected one is URL-reachable (simplify,
    // LinkedIn anchors), key valid (currentJobId too): the blocker is result count, not key validity. LinkedIn
    // embedded state unmeasured.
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
