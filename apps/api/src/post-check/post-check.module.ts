import { Module, type OnApplicationBootstrap } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { SearchModule } from '../search/search.module';
import { PostCheckController } from './post-check.controller';
import { PostCheckService } from './post-check.service';

// The service's own onModuleDestroy stops the timer and waits for the round, ahead of DbModule closing the database (pinned by app.module.spec).
@Module({
  imports: [PipelineModule, JobsModule, SearchModule], // SearchModule: SEARCH_FETCH
  controllers: [PostCheckController],
  providers: [PostCheckService],
})
export class PostCheckModule implements OnApplicationBootstrap {
  constructor(private readonly checks: PostCheckService) {}

  onApplicationBootstrap(): void {
    this.checks.start();
  }
}
