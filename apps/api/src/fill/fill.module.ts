import { Module } from '@nestjs/common';
import { ApplyModule } from '../apply/apply.module';
import { readConfig } from '../config';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ResumesModule } from '../resumes/resumes.module';
import { FillController } from './fill.controller';
import { FILL_HOME, FillService } from './fill.service';

@Module({
  imports: [ApplyModule, JobsModule, PipelineModule, ResumesModule], // the AI models and the clock come from PipelineModule
  controllers: [FillController],
  providers: [FillService, { provide: FILL_HOME, useFactory: () => readConfig().home }],
})
export class FillModule {}
