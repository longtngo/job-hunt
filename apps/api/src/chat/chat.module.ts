import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ProfileModule } from '../profile/profile.module';
import { ChatController } from './chat.controller';
import { CHAT_TIMEOUT_DEFAULT, CHAT_TIMEOUT_MS, ChatService } from './chat.service';

@Module({
  imports: [PipelineModule, JobsModule, ProfileModule],
  controllers: [ChatController],
  providers: [ChatService, { provide: CHAT_TIMEOUT_MS, useValue: CHAT_TIMEOUT_DEFAULT }],
})
export class ChatModule {}
