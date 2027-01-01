import { Inject, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { enabledFor } from '../ai-tools/ai-tools.service';
import { classify } from '../ai/classify';
import { aiModels, fakeModels, type Models } from '../ai/models';
import { readConfig, type Config } from '../config';
import type { DbHandle } from '../db/db';
import { DB } from '../db/tokens';
import { ENQUEUER } from '../jobs/enqueuer';
import { CLOCK } from '../jobs/jobs.service';
import { LinkedinBrowser, type LinkedinBrowserOptions } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import { FakeReader, PlaywrightReader, type PageReader } from '../reader/page-reader';
import { boardReader } from './boards';
import { handlers } from './handlers';
import { PIPELINE_CLASSIFY, PIPELINE_HANDLERS, PIPELINE_LINKEDIN_GATE, MatchProgress, PipelineService } from './pipeline.service';

export const PAGE_READER = Symbol('PAGE_READER');
export const AI_MODELS = Symbol('AI_MODELS');

/** The one LinkedIn browser. With the fake reader it still runs for real, but resolves no host: nothing reaches LinkedIn. */
export const linkedinBrowserFor = (cfg: Pick<Config, 'home' | 'fakeReader'>, lane: LinkedinLane, test: Pick<LinkedinBrowserOptions, 'launch' | 'userAgent'> = {}) =>
  new LinkedinBrowser({ home: cfg.home, lane, offline: cfg.fakeReader, ...test });

@Module({
  providers: [
    PipelineService,
    { provide: MatchProgress, useFactory: () => new MatchProgress() },
    // The one server clock: the research handler dates its company record by it, and JobsService (which imports this module) by the same.
    { provide: CLOCK, useValue: Date.now },
    { provide: ENQUEUER, useExisting: PipelineService },
    { provide: LinkedinLane, useFactory: () => new LinkedinLane() },
    { provide: PIPELINE_LINKEDIN_GATE, useExisting: LinkedinLane },
    { provide: LinkedinBrowser, inject: [LinkedinLane], useFactory: (lane: LinkedinLane) => linkedinBrowserFor(readConfig(), lane) },
    {
      provide: PAGE_READER,
      inject: [LinkedinBrowser],
      useFactory: (linkedin: LinkedinBrowser): PageReader => (readConfig().fakeReader ? new FakeReader() : new PlaywrightReader({ linkedin })),
    },
    {
      provide: AI_MODELS,
      inject: [DB],
      useFactory: (handle: DbHandle): Models => {
        const { home, fakeAi } = readConfig();
        return fakeAi ? fakeModels() : aiModels(home, (f) => enabledFor(handle, readConfig(), f));
      },
    },
    {
      provide: PIPELINE_HANDLERS,
      inject: [DB, PAGE_READER, AI_MODELS, CLOCK, MatchProgress],
      useFactory: (handle: DbHandle, reader: PageReader, models: Models, now: () => number, progress: MatchProgress) => {
        const { home, fakeReader } = readConfig();
        return handlers({ handle, reader, models, now, progress, boards: boardReader({ home, fetch: fakeReader ? null : fetch, now }) });
      },
    },
    { provide: PIPELINE_CLASSIFY, useValue: classify },
  ],
  exports: [PipelineService, ENQUEUER, CLOCK, AI_MODELS, LinkedinLane, LinkedinBrowser, PAGE_READER],
})
export class PipelineModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly pipeline: PipelineService,
    @Inject(PAGE_READER) private readonly reader: PageReader & { close?: () => Promise<void> },
    @Inject(LinkedinBrowser) private readonly linkedin: LinkedinBrowser,
  ) {}

  // Production restarts are whole-process only: start() runs once per process at boot, stop() once at shutdown.
  // Same-instance stop/start is not a supported restart path.
  onApplicationBootstrap(): void {
    this.pipeline.start();
  }

  // Nest runs this before DbModule's destroy hook closes the database (pinned by app.module.spec), so no tick sees it closed.
  async onModuleDestroy(): Promise<void> {
    this.pipeline.stop();
    await Promise.all([this.reader.close?.(), this.linkedin.close()]);
  }
}
