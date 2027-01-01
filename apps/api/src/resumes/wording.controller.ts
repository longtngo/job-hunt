import { WordingPut } from '@jh/shared';
import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { parse } from '../parse';
import { AsQuery, download } from './download';
import { WordingService } from './wording.service';

const Approve = z.strictObject({ updatedAt: z.number(), hash: z.string() });

@Controller('resumes/general/wording')
export class WordingController {
  constructor(private readonly wording: WordingService) {}

  @Get() get() {
    return this.wording.get();
  }

  @Post('find') @HttpCode(200) find() {
    return this.wording.find();
  }

  @Post('stop') @HttpCode(200) stop() {
    return this.wording.stop();
  }

  @Put() put(@Body() body: unknown) {
    return this.wording.put(parse(WordingPut, body));
  }

  @Post('approve') @HttpCode(200) approve(@Body() body: unknown) {
    return this.wording.approve(parse(Approve, body));
  }

  @Post('undo') @HttpCode(200) undo() {
    return this.wording.undo();
  }

  @Get('pdf') async pdf(@Query() query: unknown) {
    const { as } = parse(AsQuery, query);
    return download(await this.wording.pdf(as), as);
  }
}
