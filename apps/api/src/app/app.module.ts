import { Module } from '@nestjs/common';
import { DbModule } from '../db/db.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { JobsModule } from '../jobs/jobs.module';
import { ProfileModule } from '../profile/profile.module';
import { RoundsModule } from '../rounds/rounds.module';
import { HealthController } from './health.controller';

@Module({
  imports: [DbModule, IntegrationsModule, JobsModule, ProfileModule, RoundsModule],
  controllers: [HealthController],
})
export class AppModule {}
