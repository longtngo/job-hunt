import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ProfileModule } from '../profile/profile.module';
import { SkillsView } from './skills-view';
import { SkillsController } from './skills.controller';
import { SkillsService } from './skills.service';

@Module({
  imports: [JobsModule, PipelineModule, ProfileModule],
  controllers: [SkillsController],
  providers: [SkillsService, SkillsView],
  exports: [SkillsService],
})
export class SkillsModule {}
