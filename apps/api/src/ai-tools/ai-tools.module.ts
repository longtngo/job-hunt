import { Module } from '@nestjs/common';
import { homedir } from 'node:os';
import { readConfig } from '../config';
import { AiToolsController } from './ai-tools.controller';
import { AI_TOOLS_OPTS, AiToolsService } from './ai-tools.service';

@Module({
  controllers: [AiToolsController],
  providers: [AiToolsService, { provide: AI_TOOLS_OPTS, useFactory: () => ({ cfg: readConfig(), home: homedir(), path: process.env.PATH ?? '' }) }],
  exports: [AI_TOOLS_OPTS],
})
export class AiToolsModule {}
