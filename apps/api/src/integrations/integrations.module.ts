import { Module, type OnModuleDestroy } from '@nestjs/common';
import { CareerModule } from '../career/career.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ProfileModule } from '../profile/profile.module';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { LinkedinViewer } from './linkedin-viewer';

@Module({
  imports: [PipelineModule, ProfileModule, CareerModule],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, LinkedinViewer],
})
export class IntegrationsModule implements OnModuleDestroy {
  constructor(private readonly viewer: LinkedinViewer) {}

  // Runs before PipelineModule's destroy closes the browser context.
  async onModuleDestroy(): Promise<void> {
    await this.viewer.close('shutdown');
  }
}
