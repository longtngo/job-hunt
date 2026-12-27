import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { JobsService } from '../jobs/jobs.service';
import { parse } from '../parse';
import { PostCheckService } from './post-check.service';

const Seen = z.strictObject({ upTo: z.iso.datetime() });

@Controller('post-check')
export class PostCheckController {
  constructor(private readonly checks: PostCheckService, private readonly jobs: JobsService) {}

  @Get() status() {
    return this.checks.status();
  }

  @Post('run') @HttpCode(202) run() {
    const { started } = this.checks.checkNow(); // the round never rejects; 400 and 409 throw here
    return { started };
  }

  @Post('seen') @HttpCode(200) seen(@Body() body: unknown) {
    this.jobs.markClosedSeen(parse(Seen, body).upTo);
    return {};
  }
}
