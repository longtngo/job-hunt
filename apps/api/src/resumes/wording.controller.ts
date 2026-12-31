import { WordingPut } from '@jh/shared';
import { Body, Controller, Get, HttpCode, Post, Put, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { parse } from '../parse';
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

  @Get('pdf') async pdf() {
    // The name is made of A-Z and fixed words, so it needs no escaping in the header.
    const { name, bytes } = await this.wording.pdf();
    return new StreamableFile(bytes, { type: 'application/pdf', disposition: `attachment; filename="${name}"` });
  }
}
