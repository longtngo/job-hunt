import { Module } from '@nestjs/common';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ActivityController } from './activity.controller';
import { ActivityService } from './activity.service';

@Module({
  imports: [PipelineModule], // CLOCK
  controllers: [ActivityController],
  providers: [ActivityService],
})
export class ActivityModule {}
