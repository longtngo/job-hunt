import { Inject, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { classify } from '../ai/classify';
import { aiModels, fakeModels, type Models } from '../ai/models';
import { readConfig } from '../config';
import type { DbHandle } from '../db/db';
import { DB } from '../db/tokens';
import { ENQUEUER } from '../jobs/enqueuer';
import { LinkedinLane } from '../reader/linkedin-lane';
import { FakeReader, PlaywrightReader, type PageReader } from '../reader/page-reader';
import { handlers } from './handlers';
import { PIPELINE_CLASSIFY, PIPELINE_HANDLERS, PIPELINE_LINKEDIN_GATE, PipelineService } from './pipeline.service';

export const PAGE_READER = Symbol('PAGE_READER');
export const AI_MODELS = Symbol('AI_MODELS');

@Module({
  providers: [
    PipelineService,
    { provide: ENQUEUER, useExisting: PipelineService },
    { provide: LinkedinLane, useFactory: () => new LinkedinLane() },
    { provide: PIPELINE_LINKEDIN_GATE, useExisting: LinkedinLane },
    {
      provide: PAGE_READER,
      inject: [LinkedinLane],
      useFactory: (lane: LinkedinLane): PageReader => {
        const { home, fakeReader } = readConfig();
        return fakeReader ? new FakeReader() : new PlaywrightReader({ home, lane });
      },
    },
    {
      provide: AI_MODELS,
      useFactory: (): Models => {
        const { home, fakeAi } = readConfig();
        return fakeAi ? fakeModels() : aiModels(home);
      },
    },
    {
      provide: PIPELINE_HANDLERS,
      inject: [DB, PAGE_READER, AI_MODELS],
      useFactory: (handle: DbHandle, reader: PageReader, models: Models) => handlers({ handle, reader, models }),
    },
    { provide: PIPELINE_CLASSIFY, useValue: classify },
  ],
  exports: [PipelineService, ENQUEUER, LinkedinLane, PAGE_READER],
})
export class PipelineModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly pipeline: PipelineService,
    @Inject(PAGE_READER) private readonly reader: PageReader & { close?: () => Promise<void> },
  ) {}

  // Production restarts are whole-process only: start() runs once per process at boot, stop() once at shutdown.
  // Same-instance stop/start is not a supported restart path.
  onApplicationBootstrap(): void {
    this.pipeline.start();
  }

  // Nest runs this before DbModule's destroy hook closes the database (pinned by app.module.spec), so no tick sees it closed.
  async onModuleDestroy(): Promise<void> {
    this.pipeline.stop();
    await this.reader.close?.();
  }
}
