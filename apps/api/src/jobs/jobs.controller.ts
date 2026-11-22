import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { IsoDate, Outcome, RunKind, Status } from '@jh/shared';
import { z } from 'zod';
import { parse } from '../parse';
import { JobsService } from './jobs.service';

const CreateBody = z.object({ urls: z.array(z.string()), dryRun: z.boolean().optional() });
const PatchBody = z.object({
  notes: z.string().optional(), archived: z.boolean().optional(), followUpOn: IsoDate.nullable().optional(), followUpReason: z.string().max(120).optional(),
});
// `today`: the browser's calendar day, for the follow-up a move to Applied sets.
const StatusBody = z.object({ status: Status, outcome: Outcome.optional(), note: z.string().optional(), today: IsoDate.optional() });
const RunBody = z.object({ kind: z.enum(['read', 'screen', 'research', 'score']), fromLink: z.boolean().optional() });
const AutoDismissBody = z.strictObject({ below: z.int().min(1).max(10) });
const SourceBody = z.union([z.strictObject({ pdfPath: z.string().min(1) }), z.strictObject({ text: z.string().min(1) })]);

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get() list() {
    return this.jobs.list();
  }

  @Post('auto-dismiss') autoDismiss(@Body() body: unknown) {
    return this.jobs.dismissBelowLine(parse(AutoDismissBody, body).below);
  }

  @Get(':id') detail(@Param('id', ParseIntPipe) id: number) {
    return this.jobs.detail(id);
  }

  @Get(':id/runs') runs(@Param('id', ParseIntPipe) id: number, @Query('kind') kind: unknown) {
    return this.jobs.runs(id, parse(RunKind, kind));
  }

  @Post() create(@Body() body: unknown) {
    const b = parse(CreateBody, body);
    return this.jobs.create(b.urls, b.dryRun ?? false);
  }

  @Patch(':id') patch(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    this.jobs.patch(id, parse(PatchBody, body));
    return this.jobs.detail(id);
  }

  @Patch(':id/status') status(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const b = parse(StatusBody, body);
    this.jobs.setStatus(id, b.status, 'user', { outcome: b.outcome, note: b.note, today: b.today });
    return this.jobs.detail(id);
  }

  @Post(':id/run') @HttpCode(202) run(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const { kind, fromLink } = parse(RunBody, body);
    this.jobs.run(id, kind, fromLink);
  }

  @Post(':id/not-duplicate') @HttpCode(202) notDuplicate(@Param('id', ParseIntPipe) id: number) {
    this.jobs.notDuplicate(id);
  }

  @Post(':id/source') async source(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    await this.jobs.setSource(id, parse(SourceBody, body));
  }
}
