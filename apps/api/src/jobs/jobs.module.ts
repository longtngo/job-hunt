import { Module } from '@nestjs/common';
import { PipelineModule } from '../pipeline/pipeline.module';
import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';

@Module({
  imports: [PipelineModule],
  controllers: [JobsController],
  providers: [JobsService], // CLOCK comes from PipelineModule
  exports: [JobsService],
})
export class JobsModule {}
