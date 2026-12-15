import { Module } from '@nestjs/common';
import { PipelineModule } from '../pipeline/pipeline.module';
import { BrowserInstallService } from './browser-install.service';
import { BrowserController } from './browser.controller';
import { ClaudeAuthController } from './claude-auth.controller';
import { ClaudeAuthService } from './claude-auth.service';
import { SetupController } from './setup.controller';

/** Desktop-only routes; AppModule imports this only in shell mode. */
@Module({
  imports: [PipelineModule],
  controllers: [BrowserController, ClaudeAuthController, SetupController],
  providers: [BrowserInstallService, ClaudeAuthService],
})
export class ShellModule {}
