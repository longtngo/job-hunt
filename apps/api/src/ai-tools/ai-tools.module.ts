import { Module, type OnModuleDestroy } from '@nestjs/common';
import { homedir } from 'node:os';
import { readConfig } from '../config';
import { killRg } from '../context-folders/engine/rg';
import { AiToolsController } from './ai-tools.controller';
import { AI_TOOLS_OPTS, AiToolsService } from './ai-tools.service';

@Module({
  controllers: [AiToolsController],
  providers: [AiToolsService, { provide: AI_TOOLS_OPTS, useFactory: () => ({ cfg: readConfig(), home: homedir() }) }],
  exports: [AI_TOOLS_OPTS],
})
export class AiToolsModule implements OnModuleDestroy {
  /** A search of the context folders does not outlive the app. */
  onModuleDestroy(): void {
    killRg();
  }
}
