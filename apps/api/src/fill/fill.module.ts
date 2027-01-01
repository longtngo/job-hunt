import { Module } from '@nestjs/common';
import { readConfig } from '../config';
import { JobsModule } from '../jobs/jobs.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ResumesModule } from '../resumes/resumes.module';
import { FillController } from './fill.controller';
import { FILL_HOME, FillService } from './fill.service';
import { FormReads } from './form-reads';
import { SavedAnswers } from './saved-answers';
import { SavedAnswersController } from './saved-answers.controller';
import { SentFormsController } from './sent-forms.controller';
import { SentFormsService } from './sent-forms.service';

@Module({
  imports: [JobsModule, PipelineModule, ResumesModule], // the AI models and the clock come from PipelineModule
  controllers: [SentFormsController, FillController, SavedAnswersController],
  providers: [FillService, FormReads, SavedAnswers, SentFormsService, { provide: FILL_HOME, useFactory: () => readConfig().home }],
})
export class FillModule {}
