import { Module } from '@nestjs/common';
import { readConfig } from '../config';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ProfileController } from './profile.controller';
import { PROFILE_HOME, ProfileService } from './profile.service';

@Module({
  imports: [PipelineModule],
  controllers: [ProfileController],
  providers: [ProfileService, { provide: PROFILE_HOME, useFactory: () => readConfig().home }],
  exports: [ProfileService, PROFILE_HOME],
})
export class ProfileModule {}
