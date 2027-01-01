import { ASK_MAX, JobResumePut } from '@jh/shared';
import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { parse } from '../parse';
import { JobResumeService } from './job-resume.service';

const Approve = z.strictObject({ updatedAt: z.number(), hash: z.string() });
const Undo = z.strictObject({ was: z.enum(['approve', 'keep']), at: z.number() });
const Ask = z.strictObject({ updatedAt: z.number(), text: z.string().trim().min(1).max(ASK_MAX) });
const Pdf = z.object({ of: z.enum(['draft', 'approved']) });

/** A resume for one job (backlog 248). */
@Controller('resumes/jobs')
export class JobResumeController {
  constructor(private readonly service: JobResumeService) {}

  @Get() list() {
    return this.service.list();
  }

  @Get(':id') get(@Param('id', ParseIntPipe) id: number) {
    return this.service.get(id);
  }

  @Put(':id') put(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.service.put(id, parse(JobResumePut, body));
  }

  @Post(':id/make') @HttpCode(200) make(@Param('id', ParseIntPipe) id: number) {
    return this.service.make(id);
  }

  @Post(':id/stop') @HttpCode(200) stop(@Param('id', ParseIntPipe) id: number) {
    return this.service.stop(id);
  }

  @Post(':id/approve') @HttpCode(200) approve(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.service.approve(id, parse(Approve, body));
  }

  @Post(':id/undo') @HttpCode(200) undo(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.service.undo(id, parse(Undo, body));
  }

  @Post(':id/reopen') @HttpCode(200) reopen(@Param('id', ParseIntPipe) id: number) {
    return this.service.reopen(id);
  }

  @Post(':id/keep') @HttpCode(200) keep(@Param('id', ParseIntPipe) id: number) {
    return this.service.keep(id);
  }

  @Post(':id/ask') @HttpCode(200) ask(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.service.ask(id, parse(Ask, body));
  }

  @Post(':id/ask/stop') @HttpCode(200) stopAsk(@Param('id', ParseIntPipe) id: number) {
    return this.service.stopAsk(id);
  }

  @Delete(':id') delete(@Param('id', ParseIntPipe) id: number) {
    return this.service.delete(id);
  }

  @Get(':id/pdf') async pdf(@Param('id', ParseIntPipe) id: number, @Query() query: unknown) {
    // The name is made of A-Z, a-z, 0-9 and dashes, so it needs no escaping in the header.
    const { name, bytes } = await this.service.pdf(id, parse(Pdf, query).of);
    return new StreamableFile(bytes, { type: 'application/pdf', disposition: `attachment; filename="${name}"` });
  }

  /** What the employer has. Unnamed: the name is in the view, and an uploaded file's may hold what a header may not. */
  @Get(':id/sent/:sent') sent(@Param('id', ParseIntPipe) id: number, @Param('sent', ParseIntPipe) sent: number) {
    const { mimeType, bytes } = this.service.sentFile(id, sent);
    return new StreamableFile(bytes, { type: mimeType, disposition: 'attachment' });
  }
}
