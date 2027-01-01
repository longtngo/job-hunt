import { Body, Controller, Header, HttpCode, Param, ParseIntPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { JobsService } from '../jobs/jobs.service';
import { parse } from '../parse';
import { SentFormsService } from './sent-forms.service';

const id = z.number().int().positive();
const Answer = z.object({ label: z.string(), value: z.string(), long: z.literal(true).optional(), from: z.enum(['details', 'ai', 'saved']).optional(), changed: z.literal(true).optional() });
const Send = z.object({
  key: z.uuid(), pageUrl: z.string().max(8000), frameUrl: z.string().max(8000).optional(), title: z.string().optional(), jobId: id.optional(),
  at: z.iso.datetime(), confirmed: z.enum(['site', 'user']).nullable(), answers: z.array(Answer), selfId: z.number().int().min(0),
  file: z.object({ name: z.string(), ours: z.literal(true).optional(), source: z.enum(['job', 'general']).optional(), of: id.optional() }).optional(),
});

/** What the person submitted (backlog 287): told by the extension, answered on the job page. Every write is behind requestGuard. */
@Controller()
export class SentFormsController {
  constructor(private readonly sent: SentFormsService, private readonly jobs: JobsService) {}

  @Post('fill/sent') @HttpCode(200) @Header('Cache-Control', 'no-store') save(@Body() body: unknown) {
    return this.sent.save(parse(Send, body));
  }

  @Post('fill/sent/undo') @HttpCode(200) undo(@Body() body: unknown) {
    const b = parse(z.object({ key: z.uuid(), added: id.optional() }), body);
    return this.sent.undo(b.key, b.added);
  }

  @Post('jobs/:id/sent/:sent') @HttpCode(200) answer(@Param('id', ParseIntPipe) jobId: number, @Param('sent', ParseIntPipe) sent: number, @Body() body: unknown) {
    this.sent.answer(jobId, sent, parse(z.strictObject({ sent: z.boolean() }), body).sent);
    return this.jobs.detail(jobId);
  }

  @Post('jobs/:id/sent/:sent/undo') @HttpCode(200) reopen(@Param('id', ParseIntPipe) jobId: number, @Param('sent', ParseIntPipe) sent: number) {
    this.sent.reopen(jobId, sent);
    return this.jobs.detail(jobId);
  }
}
