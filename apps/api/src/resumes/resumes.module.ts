import { Module } from '@nestjs/common';
import { FOLDERS_FOR, foldersFor } from '../ai-tools/ai-tools.service';
import { DB } from '../db/tokens';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ProfileModule } from '../profile/profile.module';
import { SkillsModule } from '../skills/skills.module';
import { ResumeCleaner } from './cleanup';
import { JobResumeController } from './job-resume.controller';
import { JobResumeService } from './job-resume.service';
import { ResumesController } from './resumes.controller';
import { PRINTER, printAndCheck, ResumesService } from './resumes.service';
import { WordingController } from './wording.controller';
import { WordingService } from './wording.service';

@Module({
  imports: [PipelineModule, ProfileModule, JobsModule, SkillsModule], // CLOCK comes from the first
  controllers: [ResumesController, WordingController, JobResumeController],
  exports: [JobResumeService],
  providers: [{ provide: FOLDERS_FOR, inject: [DB], useFactory: foldersFor }, ResumesService, WordingService, JobResumeService, ResumeCleaner, { provide: PRINTER, useValue: printAndCheck }],
})
export class ResumesModule {}
