import { Module } from '@nestjs/common';
import { AiToolsModule } from '../ai-tools/ai-tools.module';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ProfileModule } from '../profile/profile.module';
import { ReportReader } from './report-reader';
import { ReportsController } from './reports.controller';
import { ReportsView } from './reports-view';
import { SkillsView } from './skills-view';
import { SkillsController } from './skills.controller';
import { SkillsService } from './skills.service';

@Module({
  imports: [AiToolsModule, JobsModule, PipelineModule, ProfileModule],
  controllers: [SkillsController, ReportsController],
  providers: [SkillsService, SkillsView, ReportReader, ReportsView],
  exports: [SkillsService, SkillsView, ReportReader],
})
export class SkillsModule {}
