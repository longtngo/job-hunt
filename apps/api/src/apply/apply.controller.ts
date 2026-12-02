import { Body, Controller, Delete, Get, Header, HttpCode, NotFoundException, Param, ParseIntPipe, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { AnswerInput, SavedAnswerInput, ViewInput } from '@jh/shared';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import { parse } from '../parse';
import { ApplyService } from './apply.service';
import { SavedAnswers } from './saved-answers';

const After = z.coerce.number().int().min(0);
const Enqueue = z.strictObject({ ids: z.array(z.number().int().positive()).min(1).max(1000) });
const Paused = z.strictObject({ paused: z.boolean() });
const Action = z.enum(['remove', 'stop', 'close']);
const Draft = z.strictObject({ fieldId: AnswerInput.shape.fieldId, mine: AnswerInput.shape.value });
const Take = z.strictObject({ take: z.boolean() });
const Sent = z.strictObject({ sent: z.boolean() });

/** Every write is behind requestGuard (x-job-hunt); every run action re-checks the run's state in the service (409 when stale). */
@Controller('apply')
export class ApplyController {
  constructor(
    private readonly answers: SavedAnswers,
    private readonly svc: ApplyService,
  ) {}

  @Get() summary() {
    return this.svc.summary();
  }

  @Post() enqueue(@Body() body: unknown) {
    return this.svc.enqueue(parse(Enqueue, body).ids);
  }

  @Get('basics') basics() {
    return this.svc.basics();
  }

  /** The live run's newest frame after `after`; 204 when nothing changed within 15 s. */
  @Get('live') @Header('Cache-Control', 'no-store') async live(@Query('after') after: unknown, @Res({ passthrough: true }) res: ServerResponse) {
    const f = await this.svc.frame(parse(After, after ?? 0));
    if (!f) res.statusCode = 204;
    return f ?? undefined;
  }

  @Post('pause') @HttpCode(204) pause(@Body() body: unknown) {
    this.svc.setPaused(parse(Paused, body).paused);
  }

  @Get('runs/:id') detail(@Param('id', ParseIntPipe) id: number) {
    return this.svc.detail(id);
  }

  @Delete('runs/:id') @HttpCode(204) async end(@Param('id', ParseIntPipe) id: number, @Query('action') action: unknown) {
    const a = parse(Action, action);
    if (a === 'remove') this.svc.remove(id);
    else if (a === 'stop') await this.svc.stop(id);
    else await this.svc.close(id);
  }

  @Post('runs/:id/next') @HttpCode(204) next(@Param('id', ParseIntPipe) id: number) {
    this.svc.next(id);
  }

  @Post('runs/:id/answer') @HttpCode(204) answer(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    this.svc.answer(id, parse(AnswerInput, body));
  }

  @Post('runs/:id/draft') @HttpCode(200) async draft(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const d = parse(Draft, body);
    return { drafted: await this.svc.draftAgain(id, d.fieldId, d.mine) };
  }

  @Post('runs/:id/control') @HttpCode(204) async control(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    await this.svc.control(id, parse(Take, body).take);
  }

  @Post('runs/:id/input') @HttpCode(204) async input(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    await this.svc.input(id, parse(ViewInput, body));
  }

  @Post('runs/:id/submit') @HttpCode(204) submit(@Param('id', ParseIntPipe) id: number) {
    this.svc.approve(id);
  }

  @Post('runs/:id/confirm') @HttpCode(204) confirm(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    this.svc.confirm(id, parse(Sent, body).sent);
  }

  @Post('runs/:id/keep-open') @HttpCode(204) keepOpen(@Param('id', ParseIntPipe) id: number) {
    this.svc.keepOpen(id);
  }

  @Post('runs/:id/start-over') startOver(@Param('id', ParseIntPipe) id: number) {
    return { id: this.svc.startOver(id) };
  }

  @Get('runs/:id/screenshot') screenshot(@Param('id', ParseIntPipe) id: number) {
    return new StreamableFile(this.svc.screenshot(id), { type: 'image/jpeg' });
  }

  /** The run's record of what was sent (secret values are already "(hidden)"), as a download. */
  @Get('runs/:id/record') record(@Param('id', ParseIntPipe) id: number) {
    const r = this.svc.detail(id).record;
    if (!r) throw new NotFoundException('That run has no record.');
    return new StreamableFile(Buffer.from(JSON.stringify(r, null, 2)), { type: 'application/json', disposition: `attachment; filename="application-${id}.json"` });
  }

  @Get('answers') list() {
    return this.answers.list();
  }

  @Post('answers') add(@Body() body: unknown) {
    return this.answers.add(parse(SavedAnswerInput, body));
  }

  @Patch('answers/:id') edit(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.answers.edit(id, parse(SavedAnswerInput, body));
  }

  @Delete('answers/:id') @HttpCode(204) remove(@Param('id', ParseIntPipe) id: number) {
    this.answers.remove(id);
  }
}
