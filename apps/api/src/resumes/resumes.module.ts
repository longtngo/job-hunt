import { Module } from '@nestjs/common';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ProfileModule } from '../profile/profile.module';
import { ResumesController } from './resumes.controller';
import { PRINTER, printAndCheck, ResumesService } from './resumes.service';

@Module({
  imports: [PipelineModule, ProfileModule], // CLOCK comes from the first
  controllers: [ResumesController],
  providers: [ResumesService, { provide: PRINTER, useValue: printAndCheck }],
})
export class ResumesModule {}
