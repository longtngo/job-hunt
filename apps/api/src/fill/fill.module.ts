import { Module } from '@nestjs/common';
import { ApplyModule } from '../apply/apply.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { FillController } from './fill.controller';
import { FillService } from './fill.service';

@Module({
  imports: [ApplyModule, PipelineModule], // the AI models and the clock come from PipelineModule
  controllers: [FillController],
  providers: [FillService],
})
export class FillModule {}
