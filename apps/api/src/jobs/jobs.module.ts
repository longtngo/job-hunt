import { Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { PipelineModule } from '../pipeline/pipeline.module';
import { CompaniesController } from './companies.controller';
import { JobLinkRulesController } from './job-link-rules.controller';
import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';
import { PastRunsController } from './past-runs.controller';
import { LinksService } from './links.service';
import { SnoozeWaker } from './snooze-waker';

@Module({
  imports: [PipelineModule],
  controllers: [JobsController, CompaniesController, JobLinkRulesController, PastRunsController],
  providers: [JobsService, LinksService, SnoozeWaker], // CLOCK comes from PipelineModule
  exports: [JobsService, LinksService],
})
export class JobsModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(private readonly waker: SnoozeWaker) {}

  onApplicationBootstrap(): void {
    this.waker.start();
  }

  // Stopped before DbModule's destroy hook closes the database (pinned by app.module.spec); tick() also survives a closed one.
  onModuleDestroy(): void {
    this.waker.stop();
  }
}
