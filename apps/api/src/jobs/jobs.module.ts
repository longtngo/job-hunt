import { Module } from '@nestjs/common';
import { PipelineModule } from '../pipeline/pipeline.module';
import { JobsController } from './jobs.controller';
import { CLOCK, JobsService } from './jobs.service';

@Module({
  imports: [PipelineModule],
  controllers: [JobsController],
  providers: [JobsService, { provide: CLOCK, useValue: Date.now }],
  exports: [JobsService],
})
export class JobsModule {}
