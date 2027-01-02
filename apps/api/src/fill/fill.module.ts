import { Module } from '@nestjs/common';
import { FOLDERS_FOR, foldersFor } from '../ai-tools/ai-tools.service';
import { readConfig } from '../config';
import { DB } from '../db/tokens';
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
  providers: [{ provide: FOLDERS_FOR, inject: [DB], useFactory: foldersFor }, FillService, FormReads, SavedAnswers, SentFormsService, { provide: FILL_HOME, useFactory: () => readConfig().home }],
})
export class FillModule {}
