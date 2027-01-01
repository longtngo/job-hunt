import { Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { readConfig } from '../config';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ProfileModule } from '../profile/profile.module';
import type { LinkedinBrowser } from '../reader/linkedin-browser';
import { ApplyController } from './apply.controller';
import { APPLY_BROWSER, APPLY_GATE, applyBrowserFor, appPortsOf } from './apply-browser';
import { APPLY_OPTS, ApplyService, type ApplyOpts } from './apply.service';
import { Gate } from './gate';
import { SavedAnswers } from '../fill/saved-answers';

@Module({
  imports: [PipelineModule, ProfileModule, JobsModule],
  controllers: [ApplyController],
  providers: [
    SavedAnswers,
    ApplyService,
    { provide: APPLY_OPTS, useFactory: (): ApplyOpts => ({ cfg: readConfig() }) },
    { provide: APPLY_GATE, useFactory: () => new Gate({ appPorts: appPortsOf(readConfig()), blockPrivate: !readConfig().fakeReader }) },
    { provide: APPLY_BROWSER, inject: [APPLY_GATE], useFactory: (gate: Gate) => applyBrowserFor(readConfig(), gate) },
  ],
  exports: [ApplyService, APPLY_GATE, SavedAnswers],
})
export class ApplyModule implements OnModuleDestroy {
  constructor(@Inject(APPLY_BROWSER) private readonly browser: LinkedinBrowser) {}

  onModuleDestroy() {
    return this.browser.close();
  }
}
