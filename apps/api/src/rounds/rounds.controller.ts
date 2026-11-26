import { Body, Controller, Delete, HttpCode, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { RoundInput, RoundPatch } from '@jh/shared';
import { parse } from '../parse';
import { RoundsService } from './rounds.service';

@Controller()
export class RoundsController {
  constructor(private readonly rounds: RoundsService) {}

  @Post('jobs/:id/rounds') add(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.rounds.add(id, parse(RoundInput, body));
  }

  @Patch('rounds/:id') patch(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.rounds.patch(id, parse(RoundPatch, body));
  }

  @Delete('rounds/:id') @HttpCode(204) remove(@Param('id', ParseIntPipe) id: number) {
    this.rounds.remove(id);
  }

  @Post('rounds/:id/research') @HttpCode(202) research(@Param('id', ParseIntPipe) id: number) {
    return this.rounds.research(id);
  }
}
