import { BadRequestException, Body, Controller, Get, Post, Put, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AutoDismiss, Preferences } from '@jh/shared';
import { z } from 'zod';
import { parse } from '../parse';
import { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from './profile.service';

const PutBody = z.strictObject({ preferences: Preferences.optional(), resumeText: z.string().optional(), autoDismiss: AutoDismiss.optional() });
const MAX_UPLOAD = 10 * 1024 * 1024;

@Controller()
export class ProfileController {
  constructor(
    private readonly profile: ProfileService,
    private readonly pipeline: PipelineService,
  ) {}

  @Get('profile') get() {
    return this.profile.get();
  }

  @Get('profile/linkedin-text') linkedinText() {
    return this.profile.linkedinText();
  }

  @Put('profile') put(@Body() body: unknown) {
    return this.profile.update(parse(PutBody, body));
  }

  @Post('profile/resume')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD } }))
  resume(@UploadedFile() file?: { originalname: string; buffer: Buffer }) {
    if (!file) throw new BadRequestException('Upload a PDF or Word file.');
    return this.profile.uploadResume(file.originalname, file.buffer);
  }

  @Post('profile/linkedin/import') importLinkedin() {
    return this.profile.importLinkedin();
  }

  @Post('jobs/rescore-stale') rescoreStale() {
    return this.profile.rescoreStale();
  }

  @Post('ai/resume') resumeAi() {
    this.pipeline.resumeAi();
  }
}
