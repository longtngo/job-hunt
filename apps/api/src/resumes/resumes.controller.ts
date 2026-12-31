import { Body, Controller, Get, HttpCode, Post, Query, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { parse } from '../parse';
import { ResumesService } from './resumes.service';

const Shown = z.object({ hash: z.string() });
const Approve = z.strictObject({ hash: z.string() });

@Controller('resumes')
export class ResumesController {
  constructor(private readonly resumes: ResumesService) {}

  @Get('general') general() {
    return this.resumes.general();
  }

  @Get('general/view') view(@Query() query: unknown) {
    return this.resumes.view(parse(Shown, query).hash);
  }

  @Get('general/pdf') async pdf() {
    // The name is made of A-Z and fixed words, so it needs no escaping in the header.
    const { name, bytes } = await this.resumes.pdf();
    return new StreamableFile(bytes, { type: 'application/pdf', disposition: `attachment; filename="${name}"` });
  }

  @Post('general/approve') @HttpCode(200) approve(@Body() body: unknown) {
    return this.resumes.approve(parse(Approve, body).hash);
  }
}
