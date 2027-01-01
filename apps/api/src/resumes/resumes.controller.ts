import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { CLEAN_DAYS } from '@jh/shared';
import { z } from 'zod';
import { parse } from '../parse';
import { ResumeCleaner } from './cleanup';
import { AsQuery, download } from './download';
import { ResumesService } from './resumes.service';

const Shown = z.object({ hash: z.string() });
const Approve = z.strictObject({ hash: z.string() });
const Days = z.strictObject({ days: CLEAN_DAYS });
const Purge = z.strictObject({ key: z.string() });

@Controller('resumes')
export class ResumesController {
  constructor(private readonly resumes: ResumesService, private readonly cleaner: ResumeCleaner) {}

  @Get('general') general() {
    return this.resumes.general();
  }

  @Get('general/view') view(@Query() query: unknown) {
    return this.resumes.view(parse(Shown, query).hash);
  }

  @Get('general/pdf') async pdf(@Query() query: unknown) {
    const { as } = parse(AsQuery, query);
    return download(await this.resumes.pdf(as), as);
  }

  @Get('cleanup') cleanup() {
    return this.cleaner.view();
  }

  @Put('cleanup') days(@Body() body: unknown) {
    return this.cleaner.setDays(parse(Days, body).days);
  }

  @Post('purge') @HttpCode(200) purge(@Body() body: unknown) {
    return this.cleaner.purge(parse(Purge, body).key);
  }

  @Post('general/approve') @HttpCode(200) approve(@Body() body: unknown) {
    return this.resumes.approve(parse(Approve, body).hash);
  }
}
