import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { AddServer, DeleteServer, PatchServer, ProbeBody } from '@jh/shared';
import { z } from 'zod';
import { parse } from '../parse';
import { AiToolsService } from './ai-tools.service';

const Id = z.coerce.number().int().min(1);

@Controller('ai-tools')
export class AiToolsController {
  constructor(private readonly tools: AiToolsService) {}

  @Get() list() {
    return this.tools.list();
  }

  @Post('probe') @HttpCode(200) probe(@Body() body: unknown) {
    return this.tools.dryRun(parse(ProbeBody, body));
  }

  @Post('servers') add(@Body() body: unknown) {
    return this.tools.add(parse(AddServer, body));
  }

  @Patch('servers/:id') patch(@Param('id') id: string, @Body() body: unknown) {
    return this.tools.patch(parse(Id, id), parse(PatchServer, body));
  }

  @Delete('servers/:id') @HttpCode(204) remove(@Param('id') id: string, @Body() body: unknown) {
    this.tools.remove(parse(Id, id), parse(DeleteServer, body ?? {}));
  }

  @Post('servers/:id/test') @HttpCode(200) test(@Param('id') id: string) {
    return this.tools.test(parse(Id, id));
  }
}
