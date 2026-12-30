import { ReportAnswer, ReportFolderPatch, type ReportSkillsStatus } from '@jh/shared';
import { Body, Controller, Get, HttpCode, Post, Put, Res } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { parse } from '../parse';
import { ReportReader } from './report-reader';
import { ReportsView } from './reports-view';

@Controller('report-skills')
export class ReportsController {
  constructor(
    private readonly view: ReportsView,
    private readonly reader: ReportReader,
  ) {}

  /** Written by hand: Nest sends a null as an empty body. */
  private async send(res: ServerResponse, status: Promise<ReportSkillsStatus | null>) {
    const body = JSON.stringify(await status);
    res.setHeader('content-type', 'application/json; charset=utf-8').end(body);
  }

  @Get() status(@Res() res: ServerResponse) {
    return this.send(res, this.view.status());
  }

  @Get('found') found() {
    return this.view.found();
  }

  @Post('read') @HttpCode(202) async read(@Res() res: ServerResponse) {
    await this.reader.start();
    return this.send(res, this.view.status());
  }

  @Post('stop') @HttpCode(200) stop(@Res() res: ServerResponse) {
    this.reader.stop();
    return this.send(res, this.view.status());
  }

  @Put('folders') folders(@Body() body: unknown, @Res() res: ServerResponse) {
    return this.send(res, this.view.folders(parse(ReportFolderPatch, body)));
  }

  @Put('answer') answer(@Body() body: unknown) {
    return this.view.answer(parse(ReportAnswer, body));
  }
}
