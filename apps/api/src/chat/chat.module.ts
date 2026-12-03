import { Module } from '@nestjs/common';
import { enabledFor, tickedFor } from '../ai-tools/ai-tools.service';
import { readConfig } from '../config';
import type { DbHandle } from '../db/db';
import { DB } from '../db/tokens';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ProfileModule } from '../profile/profile.module';
import { ChatController } from './chat.controller';
import { CHAT_TIMEOUT_DEFAULT, CHAT_SERVERS, CHAT_TIMEOUT_MS, ChatService } from './chat.service';

@Module({
  imports: [PipelineModule, JobsModule, ProfileModule],
  controllers: [ChatController],
  providers: [
    ChatService, { provide: CHAT_TIMEOUT_MS, useValue: CHAT_TIMEOUT_DEFAULT },
    { provide: CHAT_SERVERS, inject: [DB], useFactory: (h: DbHandle) => ({ enabled: () => enabledFor(h, readConfig(), 'chat'), ticked: () => tickedFor(h, readConfig(), 'chat') }) },
  ],
})
export class ChatModule {}
