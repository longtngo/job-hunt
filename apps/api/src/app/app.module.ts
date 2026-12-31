import { Module } from '@nestjs/common';
import { ActivityModule } from '../activity/activity.module';
import { AiToolsModule } from '../ai-tools/ai-tools.module';
import { ApplyModule } from '../apply/apply.module';
import { CareerModule } from '../career/career.module';
import { ChatModule } from '../chat/chat.module';
import { DbModule } from '../db/db.module';
import { FillModule } from '../fill/fill.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { JobsModule } from '../jobs/jobs.module';
import { LearningModule } from '../learning/learning.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { PostCheckModule } from '../post-check/post-check.module';
import { ProfileModule } from '../profile/profile.module';
import { ResumesModule } from '../resumes/resumes.module';
import { RoundsModule } from '../rounds/rounds.module';
import { SearchModule } from '../search/search.module';
import { SHELL } from '../shell/shell-mode';
import { ShellModule } from '../shell/shell.module';
import { SkillsModule } from '../skills/skills.module';
import { HealthController } from './health.controller';
import { PairingModule } from './pairing.controller';

@Module({
  imports: [ActivityModule, AiToolsModule, ApplyModule, CareerModule, ChatModule, DbModule, FillModule, IntegrationsModule, JobsModule, LearningModule, PipelineModule, PostCheckModule, ProfileModule, ResumesModule, RoundsModule, SearchModule, SkillsModule, ...(SHELL ? [ShellModule, PairingModule] : [])],
  controllers: [HealthController],
})
export class AppModule {}
