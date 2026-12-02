import { Module } from '@nestjs/common';
import { ActivityModule } from '../activity/activity.module';
import { AiToolsModule } from '../ai-tools/ai-tools.module';
import { ApplyModule } from '../apply/apply.module';
import { ChatModule } from '../chat/chat.module';
import { DbModule } from '../db/db.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { JobsModule } from '../jobs/jobs.module';
import { LearningModule } from '../learning/learning.module';
import { ProfileModule } from '../profile/profile.module';
import { RoundsModule } from '../rounds/rounds.module';
import { SearchModule } from '../search/search.module';
import { HealthController } from './health.controller';

@Module({
  imports: [ActivityModule, AiToolsModule, ApplyModule, ChatModule, DbModule, IntegrationsModule, JobsModule, LearningModule, ProfileModule, RoundsModule, SearchModule],
  controllers: [HealthController],
})
export class AppModule {}
