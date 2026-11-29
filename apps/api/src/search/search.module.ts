import { Module, type OnApplicationBootstrap } from '@nestjs/common';
import { readConfig } from '../config';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { realFetch } from './liveness';
import { SearchController } from './search.controller';
import { SEARCH_FETCH, SearchService } from './search.service';

// SearchService's own onModuleDestroy stops the timer and aborts the call, ahead of DbModule closing the database (pinned by app.module.spec).
@Module({
  imports: [PipelineModule, JobsModule],
  controllers: [SearchController],
  providers: [SearchService, { provide: SEARCH_FETCH, useFactory: () => (readConfig().fakeReader ? null : realFetch) }],
})
export class SearchModule implements OnApplicationBootstrap {
  constructor(private readonly search: SearchService) {}

  onApplicationBootstrap(): void {
    this.search.startTimer();
  }
}
