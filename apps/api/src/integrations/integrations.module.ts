import { Module, type OnModuleDestroy } from '@nestjs/common';
import { ApplyModule } from '../apply/apply.module';
import { CareerModule } from '../career/career.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ProfileModule } from '../profile/profile.module';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { GreenhouseViewer } from './greenhouse-viewer';
import { LinkedinViewer } from './linkedin-viewer';

@Module({
  imports: [PipelineModule, ProfileModule, ApplyModule, CareerModule],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, LinkedinViewer, GreenhouseViewer],
})
export class IntegrationsModule implements OnModuleDestroy {
  constructor(
    private readonly viewer: LinkedinViewer,
    private readonly gh: GreenhouseViewer,
  ) {}

  // Runs before PipelineModule's destroy closes the browser context.
  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.viewer.close('shutdown'), this.gh.close('shutdown')]);
  }
}
