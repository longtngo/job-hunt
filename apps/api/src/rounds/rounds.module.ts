import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { RoundsController } from './rounds.controller';
import { RoundsService } from './rounds.service';

@Module({ imports: [JobsModule, PipelineModule], controllers: [RoundsController], providers: [RoundsService] })
export class RoundsModule {}
